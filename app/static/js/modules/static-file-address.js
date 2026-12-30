// Where the page's fixed files (app/static: its JSON rules and settings) are, under the version its
// own scripts loaded with (/static/v/<version>/, app/services/static_files_version.py). The browser
// keeps a file from there until the version changes, so a reload asks for none of them again; the
// plain address is asked about on every load, a round trip each. A leaf module.
const TWO_FOLDERS_UP = '../../';

export function staticFileAddress(path) {
    if (typeof path !== 'string' || path === '' || path.startsWith('/')) {
        throw new Error('staticFileAddress requires a path within app/static');
    }
    return new URL(`${TWO_FOLDERS_UP}${path}`, import.meta.url).href;
}
