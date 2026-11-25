// Runs a piece of a browser module that a unit test cannot import (the event files pull in the
// whole page). The piece is cut out by the names of the functions around it and run with
// stand-ins for everything it uses, so the test checks what the code does, not how it is spelled.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// Read with \n line ends: a Windows checkout writes \r\n.
export function readAppSource(pathFromApp) {
    return readFileSync(new URL(`../../app/${pathFromApp}`, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
}

/** The source from `startMarker` up to `endMarker`, both of which must be there. */
export function sliceOf(source, startMarker, endMarker) {
    const start = source.indexOf(startMarker);
    assert.notEqual(start, -1, `${startMarker} must exist`);
    const end = source.indexOf(endMarker, start + startMarker.length);
    assert.notEqual(end, -1, `${endMarker} must follow ${startMarker}`);
    return source.slice(start, end);
}

/**
 * Runs `code` with `dependencies` as its outside world and returns what `returned` names.
 * A module the code loads late (`await import(...)`) is taken from `lateModules`, by its path.
 */
export function runSlice(code, dependencies, returned, lateModules) {
    const body = code
        .replace(/^export /gm, '')
        .replace(/await import\(('[^']+')\)/g, 'lateModule($1)');
    const lateModule = (path) => {
        assert.ok(Object.hasOwn(lateModules, path), `no stand-in for the module ${path}`);
        return lateModules[path];
    };
    const names = ['lateModule', ...Object.keys(dependencies)];
    const values = [lateModule, ...Object.values(dependencies)];
    return new Function(...names, `${body}\nreturn { ${returned.join(', ')} };`)(...values);
}
