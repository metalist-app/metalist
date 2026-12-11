import { ApplicationState } from './application-state.js';
import { AuthStateMachine } from './auth-state-machine.js';
import { HTTP_STATUS } from './http-status.js';
import { SupersededAuthError, withAuthRefusalContext } from './expected-errors.js';

const UNSET_SENDER = null;

const transportState = ApplicationState.createFields('app-transport', {
    sender: UNSET_SENDER,
});

const responseGenerations = ApplicationState.createWeakCollection('app-transport.response-generations', 'map');

function activeSender() {
    if (transportState.sender !== UNSET_SENDER) return transportState.sender;
    return (resource, init) => {
        if (init === undefined) return globalThis.fetch(resource);
        return globalThis.fetch(resource, init);
    };
}

/**
 * Single client HTTP transport gateway. Every application fetch goes through here so every
 * outbound request carries its starting sign-in generation without caller boilerplate and late
 * 401 refusals from superseded sessions are identified structurally.
 */
export const AppTransport = Object.freeze({
    async fetch(resource, init) {
        const startedGeneration = AuthStateMachine.generation;
        const response = await activeSender()(resource, init);
        if (response !== null && typeof response === 'object') {
            responseGenerations.set(response, startedGeneration);
        }
        return response;
    },

    startedGenerationFor(response) {
        if (response !== null && typeof response === 'object' && responseGenerations.has(response)) {
            return responseGenerations.get(response);
        }
        return null;
    },

    buildHttpError({ response, createError }) {
        if (typeof createError !== 'function') throw new Error('AppTransport.buildHttpError requires createError');
        const startedGeneration = AppTransport.startedGenerationFor(response);
        let status = null;
        if (response !== null && typeof response === 'object') status = response.status;
        if (status === HTTP_STATUS.UNAUTHORIZED && AuthStateMachine.isSupersededGeneration(startedGeneration)) {
            const raw = createError();
            return new SupersededAuthError(raw.message);
        }
        return withAuthRefusalContext(createError(), status, startedGeneration);
    },

    setSenderForTest(sender) {
        if (typeof sender !== 'function') throw new Error('setSenderForTest requires sender function');
        transportState.sender = sender;
    },

    restoreSender() {
        if (transportState.sender !== UNSET_SENDER) transportState.sender = UNSET_SENDER;
    },
});
