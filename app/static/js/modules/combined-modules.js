// Runs the page's modules from the two files the server joins them into (app/services/
// combined_scripts.py), in the order and with the meaning the browser gives modules in files of
// their own: a module runs once, after what it imports; its functions can be used by a module
// that imports it in a circle before it has run; an imported name has its value as soon as the
// other module gives it. The one module that is never joined, and a leaf: each page has one
// JoinedModules, made by the first joined file.
//
// A joined module is a generator function. Up to its `yield` it says what it takes from others
// and hands out its functions; the rest is the module's own text.

const DEFINED = 'defined';
const LINKED = 'linked';
const RUNNING = 'running';
const DONE = 'done';

function publish(module, values) {
    for (const [name, value] of Object.entries(values)) {
        module.given[name] = value;
        for (const take of module.takers) {
            if (Object.hasOwn(take, name)) take[name](value);
        }
    }
}

// `take` has one function per name taken from the other module.
function link(source, take) {
    for (const [name, receive] of Object.entries(take)) {
        if (name in source.given) receive(source.given[name]);
    }
    if (source.state !== DONE) source.takers.push(take);
}

function runToEnd(module) {
    // One that throws stays RUNNING: asked for again, it says so (#collect).
    module.state = RUNNING;
    module.steps.next();
    module.state = DONE;
    module.steps = null;
    module.takers = [];
    Object.freeze(module.given);
}

export class JoinedModules {
    #modules = new Map();
    #folder;
    #loadRest;
    // The joined file being read: its modules follow.
    #file = '';

    // folder: the scripts' address, ending in a slash. loadRest: fetches the second joined file,
    // for the first import() of a module that is not defined yet.
    constructor(folder, loadRest) {
        if (typeof folder !== 'string' || !folder.endsWith('/')) {
            throw new Error('JoinedModules requires the address of the scripts\' folder');
        }
        if (typeof loadRest !== 'function') {
            throw new Error('JoinedModules requires a function that loads the second joined file');
        }
        this.#folder = folder;
        this.#loadRest = loadRest;
    }

    startFile(file) {
        this.#file = file;
    }

    // lineBefore: the line of the joined file just before the module's own line 1.
    define(name, lineBefore, imports, body) {
        if (this.#modules.has(name)) {
            throw new Error(`${name} is defined twice`);
        }
        this.#modules.set(name, {
            name, file: this.#file, lineBefore, imports, body, state: DEFINED, steps: null, given: Object.create(null), takers: [],
        });
    }

    /** Which module, and which of its lines, a line of a joined file is; any other is itself. */
    placeOf(file, line) {
        const above = [...this.#modules.values()]
            .filter((module) => module.file === file && module.lineBefore < line);
        if (above.length === 0) return { file, line };
        // Each file's modules are defined in the order they stand in it.
        const module = above.at(-1);
        return { file: module.name, line: line - module.lineBefore };
    }

    #named(name) {
        if (!this.#modules.has(name)) {
            throw new Error(`No module ${name} in the joined scripts`);
        }
        return this.#modules.get(name);
    }

    async #importFrom(address, specifier) {
        const name = new URL(specifier, address).href.slice(this.#folder.length);
        if (!this.#modules.has(name)) await this.#loadRest();
        return this.run(name);
    }

    #begin(module) {
        const address = `${this.#folder}${module.name}`;
        module.state = LINKED;
        module.steps = module.body(
            (source, take) => link(this.#named(source), take),
            (source) => this.#named(source).given,
            (values) => publish(module, values),
            (specifier) => this.#importFrom(address, specifier),
            address,
        );
        module.steps.next();
    }

    // The module and those under it that have not run, what a module imports before the module.
    #collect(module, found, entered) {
        if (module.state === DONE || entered.has(module)) return;
        if (module.state === RUNNING) {
            throw new Error(`${module.name} failed when it first ran`);
        }
        entered.add(module);
        for (const name of module.imports) this.#collect(this.#named(name), found, entered);
        found.push(module);
    }

    /** The module's exports, once it and all it imports have run. */
    run(name) {
        const module = this.#named(name);
        const waiting = [];
        this.#collect(module, waiting, new Set());
        for (const next of waiting) {
            if (next.state === DEFINED) this.#begin(next);
        }
        for (const next of waiting) runToEnd(next);
        return module.given;
    }
}
