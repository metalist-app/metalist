import { escapeHtml } from '../html-escape.js';

// When this install's connections can't use post-quantum key exchange, the provider's tab says so
// in one line; the tooltip says why and how to fix it (post-quantum-key-exchange.md, section 6).
export function postQuantumLineHtml(state) {
    if (state.sendsWithPostQuantum !== false) {
        return '';
    }
    const tooltip = 'A recording of what MetaList sends to the AI provider could be read by a future quantum computer: '
        + `this install's Python can't use post-quantum key exchange. To fix it, install MetaList again with: ${state.postQuantumFix}`;
    return `<p class="ai-settings-hint ai-settings-indented ai-settings-key-warning" id="ai-agent-post-quantum" title="${escapeHtml(tooltip)}">Sent without post-quantum key exchange on this install.</p>`;
}
