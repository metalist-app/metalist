import { escapeHtml } from '../html-escape.js';

const CHOICE_LAYOUTS = ['grid', 'stacked', 'compact', 'pair', 'quad'];
// A layout's classes: a pair is compact cards two across, a quad four across.
const LAYOUT_CLASSES = { grid: 'is-grid', stacked: 'is-stacked', compact: 'is-compact', pair: 'is-compact is-pair', quad: 'is-compact is-quad' };

// The choices as cards: side by side ('grid'), one under another ('stacked': a list that
// grows, as the import's sources will), or small and one under another ('compact': two sets
// of choices on one screen), or two small cards side by side ('pair'). A card's badge and
// text show when it has them.
export function choiceCardsHtml(key, chosen, cards, layout) {
    if (!CHOICE_LAYOUTS.includes(layout)) {
        throw new Error(`choiceCardsHtml requires a layout: ${CHOICE_LAYOUTS.join(' or ')}`);
    }
    return `<div class="wizard-choices ${LAYOUT_CLASSES[layout]}">${cards.map((card) => `
        <button type="button" class="wizard-choice${card.value === chosen ? ' is-chosen' : ''}"
            data-choice-key="${escapeHtml(key)}" data-choice-value="${escapeHtml(card.value)}" aria-pressed="${card.value === chosen}">
            <span class="wizard-choice-check" aria-hidden="true">✓</span>
            <span class="wizard-choice-title">${escapeHtml(card.title)}</span>
            ${card.badge ? `<span class="wizard-choice-badge">${escapeHtml(card.badge)}</span>` : ''}
            ${card.text ? `<span class="wizard-choice-text">${escapeHtml(card.text)}</span>` : ''}
        </button>`).join('')}</div>`;
}
