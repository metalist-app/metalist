"""The page's scripts joined into two files, so a first load asks for two instead of 400.

A browser speaking HTTP/1.1 asks for six files at a time, and learns which modules a module
imports only once it has it: the first load after an update took 11.8 s with 100 ms of network
delay (docs/design/hosted-search-stall.md, "Network audit", row 8). The source stays one module
per file, with no build step: the server joins them when a page first asks (about half a second,
again only for files that changed), and tests, the maintainer's checkout and an installed
MetaList all run the same joined files.

    combined/sign-in.js    main.js and all it imports: the login page's own code
    combined/workspace.js  everything else those modules can reach, import() included

Each module becomes one function, so its names stay its own, and app/static/js/modules/
combined-modules.js runs them in the order the browser would. The module's text is unchanged
except for its import and export statements, and keeps its lines: line n of a module is line
n plus a constant of the joined file. A module's own address answers a small module that passes
on the joined one, so whoever imports it by address gets the same single instance.

Only the forms the page's code uses are joined: named and namespace imports, exported functions,
classes and constants, and export lists. Anything else is refused by name (a default export, an
exported `let`, whose importers would miss a later assignment, or an `await` outside functions).
"""

from __future__ import annotations

from collections.abc import Mapping, Sequence
from dataclasses import dataclass
import gzip
import json
from pathlib import Path, PurePosixPath
import re
import threading

from tree_sitter import Language, Node, Parser
import tree_sitter_javascript

# The two joined files, by their address under /static/v/<version>/js/.
SIGN_IN_FILE = "combined/sign-in.js"
WORKSPACE_FILE = "combined/workspace.js"
# What runs them; it is a file of its own, and never joined.
RUNNER_MODULE = "modules/combined-modules.js"
# What tells a problem report which module a line of a joined file is from.
PLACES_MODULE = "modules/joined-places.js"
_SIGN_IN_ENTRY = "main.js"
_VENDOR_FOLDER = "vendor"
_GZIP_LEVEL = 6
# The names a joined module's function is given. No module may use one of its own.
_GIVEN_NAMES = ("$link", "$all", "$publish", "$import", "$address")
_GIVEN_NAME_PATTERN = re.compile(rb"\$(?:link|all|publish|import|address)\b")
_LANGUAGE = Language(tree_sitter_javascript.language())
_FUNCTION_TYPES = frozenset({"function_declaration", "generator_function_declaration"})
_SCOPE_TYPES = _FUNCTION_TYPES | {
    "arrow_function", "function_expression", "generator_function", "method_definition", "class_static_block",
}


class ScriptNotJoinable(ValueError):
    """A module uses a form the joined files do not carry."""


@dataclass(frozen=True)
class _Edit:
    """Bytes start to end of a module's text become text."""

    start: int
    end: int
    text: str


@dataclass(frozen=True)
class _ImportedName:
    source: str
    name: str
    # What the module calls it; "" for a name only passed on (`export { a } from`).
    local: str
    # The names it is exported under in turn.
    passed_on_as: tuple[str, ...]


@dataclass(frozen=True)
class JoinedModule:
    """One module, ready to be joined."""

    name: str
    # Its static imports, in order, each once.
    imports: tuple[str, ...]
    # The modules it names in an import() call.
    lazy_imports: tuple[str, ...]
    exports: tuple[str, ...]
    imported_names: tuple[_ImportedName, ...]
    # The function's text; its first line is the module's line 1 after one line of preamble.
    preamble: str
    body: str


def _text(node: Node) -> str:
    text = node.text
    assert text is not None, "a node of a parsed file has its text"
    return text.decode("utf-8")


def _field(node: Node, name: str) -> Node:
    child = node.child_by_field_name(name)
    assert child is not None, f"{node.type} has a {name}"
    return child


def _names_of(specifier: Node) -> tuple[str, str]:
    """The two names of `a as b` in an import or export list, or `a` twice."""
    name = _text(_field(specifier, "name"))
    alias = specifier.child_by_field_name("alias")
    if alias is None:
        return name, name
    return name, _text(alias)


def _descendants(root: Node) -> list[Node]:
    found: list[Node] = []
    waiting = [root]
    while waiting:
        node = waiting.pop()
        found.append(node)
        waiting.extend(node.children)
    return found


def _is_outside_functions(node: Node) -> bool:
    above = node.parent
    while above is not None:
        if above.type in _SCOPE_TYPES:
            return False
        above = above.parent
    return True


class _ModuleReader:
    """Reads one module's imports and exports, and the edits that take them out of its text."""

    def __init__(self, name: str, source: bytes) -> None:
        self._name = name
        self._source = source
        self._edits: list[_Edit] = []
        self._imports: list[str] = []
        self._lazy_imports: list[str] = []
        self._namespaces: list[tuple[str, str]] = []
        # (source, name there, name here)
        self._named: list[tuple[str, str, str]] = []
        # (source, name there, name exported)
        self._passed_on: list[tuple[str, str, str]] = []
        self._exported_functions: list[str] = []
        self._exported_values: list[str] = []
        # Export lists: (name here, name exported)
        self._listed: list[tuple[str, str]] = []

    def _refuse(self, node: Node, what: str) -> ScriptNotJoinable:
        line = node.start_point[0] + 1
        return ScriptNotJoinable(f"{self._name}:{line}: {what} can't be joined with the page's other scripts")

    def _module_named(self, literal: Node) -> str:
        """The module a quoted address names, seen from this one."""
        address = _text(literal)[1:-1]
        if not address.startswith("."):
            raise self._refuse(literal, f"an import of {address}, which is not a file beside this one,")
        parts: list[str] = []
        for part in (*PurePosixPath(self._name).parent.parts, *address.split("/")):
            if part == "..":
                if not parts:
                    raise self._refuse(literal, f"an import of {address}, outside the scripts' folder,")
                parts.pop()
            elif part != ".":
                parts.append(part)
        return "/".join(parts)

    def _take_out(self, start: int, end: int) -> None:
        """Blanks text, keeping its line breaks and its width."""
        taken = self._source[start:end].decode("utf-8")
        self._edits.append(_Edit(start, end, re.sub(r"[^\r\n]", " ", taken)))

    def _note_import(self, source: str) -> None:
        if source not in self._imports:
            self._imports.append(source)

    def _read_import(self, statement: Node) -> None:
        source = self._module_named(_field(statement, "source"))
        self._note_import(source)
        self._take_out(statement.start_byte, statement.end_byte)
        for clause in (child for child in statement.children if child.type == "import_clause"):
            for part in clause.named_children:
                if part.type == "namespace_import":
                    self._namespaces.append((source, _text(part.named_children[0])))
                elif part.type == "named_imports":
                    self._read_imported_names(source, part)
                else:
                    raise self._refuse(part, "a default import")

    def _read_imported_names(self, source: str, names: Node) -> None:
        for specifier in (child for child in names.named_children if child.type == "import_specifier"):
            there, here = _names_of(specifier)
            self._named.append((source, there, here))

    def _read_export(self, statement: Node) -> None:
        declaration = statement.child_by_field_name("declaration")
        if declaration is not None:
            self._read_exported_declaration(statement, declaration)
            return
        clauses = [child for child in statement.children if child.type == "export_clause"]
        if not clauses:
            raise self._refuse(statement, "a default or a star export")
        pairs = [_names_of(child) for child in clauses[0].named_children if child.type == "export_specifier"]
        source_literal = statement.child_by_field_name("source")
        if source_literal is None:
            self._listed.extend(pairs)
        else:
            source = self._module_named(source_literal)
            self._note_import(source)
            self._passed_on.extend((source, there, exported) for there, exported in pairs)
        self._take_out(statement.start_byte, statement.end_byte)

    def _read_exported_declaration(self, statement: Node, declaration: Node) -> None:
        self._take_out(statement.start_byte, declaration.start_byte)
        if declaration.type in _FUNCTION_TYPES:
            # Usable by its importers before this module has run, as any function declaration is.
            self._exported_functions.append(_text(_field(declaration, "name")))
            return
        if declaration.type == "class_declaration":
            names = [_text(_field(declaration, "name"))]
        elif declaration.type == "lexical_declaration" and _text(declaration.children[0]) == "const":
            declared = [_field(child, "name") for child in declaration.children if child.type == "variable_declarator"]
            if any(name.type != "identifier" for name in declared):
                raise self._refuse(declaration, "an exported destructuring")
            names = [_text(name) for name in declared]
        else:
            raise self._refuse(declaration, "an exported variable that can change")
        self._exported_values.extend(names)
        self._edits.append(_Edit(statement.end_byte, statement.end_byte, f";$publish({{{', '.join(names)}}});"))

    def _read_everywhere(self, root: Node) -> None:
        """What may stand anywhere: import(), import.meta.url, await outside functions."""
        for node in _descendants(root):
            if node.type == "call_expression" and node.children[0].type == "import":
                self._read_lazy_import(node)
            elif node.type == "meta_property" and _text(node) == "import.meta":
                self._read_own_address(node)
            elif node.type == "await" and _is_outside_functions(node):
                raise self._refuse(node, "an await outside functions")

    def _read_lazy_import(self, call: Node) -> None:
        address = _field(call, "arguments").named_children[0]
        # An address worked out while running is a vendor file's: the browser's own import.
        if address.type == "string":
            self._lazy_imports.append(self._module_named(address))
            self._edits.append(_Edit(call.children[0].start_byte, call.children[0].end_byte, "$import"))

    def _read_own_address(self, node: Node) -> None:
        use = node.parent
        if use is None or _text(use) != "import.meta.url":
            raise self._refuse(node, "a use of import.meta other than import.meta.url")
        self._edits.append(_Edit(use.start_byte, use.end_byte, "$address"))

    def _functions_declared(self, root: Node) -> frozenset[str]:
        return frozenset(_text(_field(node, "name")) for node in root.children if node.type in _FUNCTION_TYPES)

    def read(self) -> JoinedModule:
        if _GIVEN_NAME_PATTERN.search(self._source) is not None:
            raise ScriptNotJoinable(f"{self._name}: {', '.join(_GIVEN_NAMES)} are taken by the joined files")
        root = Parser(_LANGUAGE).parse(self._source).root_node
        if root.has_error:
            raise ScriptNotJoinable(f"{self._name} is not valid JavaScript")
        for statement in root.children:
            if statement.type == "import_statement":
                self._read_import(statement)
            elif statement.type == "export_statement":
                self._read_export(statement)
        self._read_everywhere(root)
        return self._joined(self._functions_declared(root))

    def _joined(self, functions: frozenset[str]) -> JoinedModule:
        imported_here = {here for _source, _there, here in self._named}
        first = [*((name, name) for name in self._exported_functions),
                 *(pair for pair in self._listed if pair[0] in functions)]
        last = [pair for pair in self._listed if pair[0] not in functions and pair[0] not in imported_here]
        names = [
            *(_ImportedName(source, there, here, tuple(exported for local, exported in self._listed if local == here))
              for source, there, here in self._named),
            *(_ImportedName(source, there, "", (exported,)) for source, there, exported in self._passed_on),
        ]
        exports = [
            *self._exported_functions, *self._exported_values, *(exported for _here, exported in self._listed),
            *(exported for _source, _there, exported in self._passed_on),
        ]
        return JoinedModule(
            name=self._name, imports=tuple(self._imports), lazy_imports=tuple(dict.fromkeys(self._lazy_imports)),
            exports=tuple(exports), imported_names=tuple(names),
            preamble=self._preamble(names, first), # On a line of its own: the module may end in a comment.
            body=f"{self._edited()}\n{_publish(last)}",
        )

    def _preamble(self, names: Sequence[_ImportedName], first: Sequence[tuple[str, str]]) -> str:
        locals_declared = [name.local for name in names if name.local != ""]
        parts = [f"let {', '.join(locals_declared)};" if locals_declared else ""]
        parts.extend(f"const {here} = $all({json.dumps(source)});" for source, here in self._namespaces)
        for source in self._imports:
            # One name can be both used here and passed on.
            taken: dict[str, str] = {}
            for name in (name for name in names if name.source == source):
                if name.name not in taken:
                    taken[name.name] = ""
                taken[name.name] += _received(name)
            if taken:
                setters = ", ".join(f"{name}: ($value) => {{{text}}}" for name, text in taken.items())
                parts.append(f"$link({json.dumps(source)}, {{{setters}}});")
        return "".join([*parts, _publish(first), "yield;"])

    def _edited(self) -> str:
        pieces: list[bytes] = []
        position = 0
        for edit in sorted(self._edits, key=lambda edit: (edit.start, edit.end)):
            assert edit.start >= position, f"{self._name}: two edits overlap at byte {edit.start}"
            pieces.extend((self._source[position:edit.start], edit.text.encode("utf-8")))
            position = edit.end
        pieces.append(self._source[position:])
        return b"".join(pieces).decode("utf-8")


def _received(name: _ImportedName) -> str:
    """What is done with an imported value when it comes."""
    steps = [f"$publish({{{exported}: $value}});" for exported in name.passed_on_as]
    if name.local != "":
        steps.insert(0, f"{name.local} = $value;")
    return "".join(steps)


def _publish(pairs: Sequence[tuple[str, str]]) -> str:
    if not pairs:
        return ""
    return f"$publish({{{', '.join(f'{exported}: {here}' for here, exported in pairs)}}});"


def read_module(name: str, source: bytes) -> JoinedModule:
    return _ModuleReader(name, source).read()


def _reachable(start: str, modules: Mapping[str, JoinedModule], *, with_lazy_imports: bool) -> list[str]:
    """start and every module under it, what a module imports before the module itself."""
    found: dict[str, None] = {}
    entered: set[str] = set()
    waiting: list[tuple[str, bool]] = [(start, False)]
    while waiting:
        name, are_imports_done = waiting.pop()
        if are_imports_done:
            found[name] = None
            continue
        if name in entered:
            continue
        if name not in modules:
            raise ScriptNotJoinable(f"{name} is imported and is not one of the page's scripts")
        entered.add(name)
        waiting.append((name, True))
        module = modules[name]
        below = [*module.imports, *(module.lazy_imports if with_lazy_imports else ())]
        waiting.extend((other, False) for other in reversed(below))
    return list(found)


def _check_imported_names(modules: Mapping[str, JoinedModule]) -> None:
    """A name imported from a module that has no such export, which a browser refuses to load."""
    for module in modules.values():
        for name in module.imported_names:
            if name.name not in modules[name.source].exports:
                raise ScriptNotJoinable(f"{module.name}: {name.source} exports no {name.name}")


def _joined_file(names: Sequence[str], modules: Mapping[str, JoinedModule], opening: str) -> str:
    """opening is one line."""
    pieces = [f"{opening}\n"]
    # How many lines the file has so far.
    lines = 1
    for name in names:
        module = modules[name]
        # The parentheses make the browser compile the function at once: it is about to run.
        # The number is the line of the joined file just before the module's line 1.
        joined = (
            f"scripts.define({json.dumps(name)}, {lines + 1}, {json.dumps(list(module.imports))}, "
            f"(function* ({', '.join(_GIVEN_NAMES)}) {{{module.preamble}\n{module.body}\n}}));\n"
        )
        pieces.append(joined)
        lines += joined.count("\n")
    if PLACES_MODULE in names:
        pieces.append(
            f"scripts.run({json.dumps(PLACES_MODULE)}).nameJoinedPlacesWith((file, line) => scripts.placeOf(file, line));\n")
    return "".join(pieces)


@dataclass(frozen=True)
class ScriptFile:
    text: bytes
    compressed: bytes


@dataclass(frozen=True)
class _JoinedScripts:
    # Every script's path, size and change time, as they were joined.
    facts: tuple[tuple[str, int, int], ...]
    files: Mapping[str, ScriptFile]


def _script_file(text: str) -> ScriptFile:
    encoded = text.encode("utf-8")
    return ScriptFile(text=encoded, compressed=gzip.compress(encoded, compresslevel=_GZIP_LEVEL, mtime=0))


def _own_address_text(module: JoinedModule, holder: str) -> str:
    """What the module's own address answers: the joined module, passed on."""
    root = "./" + "../" * (len(PurePosixPath(module.name).parts) - 1)
    lines = [
        f"import {{ scripts }} from '{root}{holder}';",
        f"const $module = scripts.run({json.dumps(module.name)});",
        *(f"export const {name} = $module.{name};" for name in module.exports),
    ]
    return "\n".join(lines) + "\n"


def join_scripts(modules: Mapping[str, JoinedModule]) -> dict[str, str]:
    """Every address the joined scripts answer, with its text."""
    everything = _reachable(_SIGN_IN_ENTRY, modules, with_lazy_imports=True)
    sign_in = _reachable(_SIGN_IN_ENTRY, modules, with_lazy_imports=False)
    in_sign_in = frozenset(sign_in)
    workspace = [name for name in everything if name not in in_sign_in]
    _check_imported_names({name: modules[name] for name in everything})
    texts = {
        SIGN_IN_FILE: _joined_file(sign_in, modules, (
            f"import {{ JoinedModules }} from '../{RUNNER_MODULE}'; "
            f"export const scripts = new JoinedModules(new URL('../', import.meta.url).href, "
            f"() => import('../{WORKSPACE_FILE}')); scripts.startFile({json.dumps(SIGN_IN_FILE)});")),
        WORKSPACE_FILE: _joined_file(
            workspace, modules, (
                f"import {{ scripts }} from '../{SIGN_IN_FILE}'; export {{ scripts }}; "
                f"scripts.startFile({json.dumps(WORKSPACE_FILE)});")),
    }
    for names, holder in ((sign_in, SIGN_IN_FILE), (workspace, WORKSPACE_FILE)):
        texts.update((name, _own_address_text(modules[name], holder)) for name in names)
    return texts


class CombinedScripts:
    """The joined files of one scripts' folder, joined again when a script changed."""

    def __init__(self, directory: Path) -> None:
        self._directory = directory
        self._lock = threading.Lock()
        self._modules: dict[tuple[str, int, int], JoinedModule] = {}
        self._joined = _JoinedScripts(facts=(), files={})

    def _facts(self) -> tuple[tuple[str, int, int], ...]:
        facts: list[tuple[str, int, int]] = []
        for path in sorted(self._directory.rglob("*.js")):
            name = path.relative_to(self._directory).as_posix()
            if _VENDOR_FOLDER in PurePosixPath(name).parts or name == RUNNER_MODULE:
                continue
            found = path.stat()
            facts.append((name, found.st_size, found.st_mtime_ns))
        return tuple(facts)

    def _read(self, facts: tuple[tuple[str, int, int], ...]) -> dict[str, JoinedModule]:
        """Every module the page can reach; one that did not change is not read again."""
        known = {fact[0]: fact for fact in facts}
        modules: dict[str, JoinedModule] = {}
        waiting = [_SIGN_IN_ENTRY]
        while waiting:
            name = waiting.pop()
            if name in modules:
                continue
            if name not in known:
                raise ScriptNotJoinable(f"{name} is imported and is not one of the page's scripts")
            fact = known[name]
            if fact not in self._modules:
                self._modules[fact] = read_module(name, (self._directory / name).read_bytes())
            modules[name] = self._modules[fact]
            waiting.extend((*modules[name].imports, *modules[name].lazy_imports))
        self._modules = {fact: module for fact, module in self._modules.items() if module.name in modules
                         and known[module.name] == fact}
        return modules

    def files(self) -> Mapping[str, ScriptFile]:
        """Every address the joined scripts answer, for the scripts as they are now."""
        with self._lock:
            facts = self._facts()
            if facts != self._joined.facts:
                texts = join_scripts(self._read(facts))
                self._joined = _JoinedScripts(
                    facts=facts, files={address: _script_file(text) for address, text in texts.items()})
            return self._joined.files
