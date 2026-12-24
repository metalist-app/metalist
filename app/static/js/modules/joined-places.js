// Which module a line of a script is from. The server joins the page's modules into two files
// (app/services/combined_scripts.py), so an error's stack names lines of those; a problem report
// names the module and its own line instead. The joined file says how; a leaf module.
import { ApplicationState } from './application-state.js';

const placesState = ApplicationState.createFields('joined-places', {
    // From the joined files; null where the modules are files of their own (the unit tests).
    placeOf: null,
});

export function nameJoinedPlacesWith(placeOf) {
    if (typeof placeOf !== 'function') {
        throw new Error('nameJoinedPlacesWith requires a function');
    }
    placesState.placeOf = placeOf;
}

export function sourcePlace(file, line) {
    if (placesState.placeOf === null) return { file, line };
    return placesState.placeOf(file, line);
}
