// Registry of focused browser suites and `scale`: declares each suite's module(s), whether
// it requires an isolated server+browser lifecycle, and lazy dynamic loader.
import {SCALE_SUITE} from './browser-suite-names.mjs';

export const SHARED_AI_CHAT_SUITE = 'shared-ai-chat';
export const SHARED_AI_CHAT_SCRIPT_PATH = 'tests/fixtures/scripted-ai/slow-answer.json';

function simpleSuite(modulePath, exportName, label, isolated) {
  return {
    modules: [modulePath],
    isolated,
    label,
    async run({page}) {
      const mod = await import(modulePath);
      await mod[exportName](page);
    },
  };
}

export const SUITE_REGISTRY = Object.freeze({
  'ai-selected-note': simpleSuite('./browser-ai-selected-note-regressions.mjs', 'checkAiSelectedNote', 'selected-note chat regressions', false),
  [SCALE_SUITE]: {
    modules: ['./browser-scale-regressions.mjs'],
    isolated: true,
    label: 'scale regressions',
    async run({page, scaleRootCount}) {
      const {SCALE_NOTE_COUNT, checkScale} = await import('./browser-scale-regressions.mjs');
      await checkScale(page, {rootCount: scaleRootCount});
      return `scale regressions (${SCALE_NOTE_COUNT.toLocaleString('en-US')} notes)`;
    },
  },
  'ai-response-menu': simpleSuite('./browser-ai-response-menu-regressions.mjs', 'checkAiResponseMenu', 'AI response menu regressions', false),
  'ai-privacy': {
    modules: ['./browser-ai-privacy-regressions.mjs'],
    isolated: false,
    label: 'AI privacy preview regressions',
    async run({page}) {
      const {checkAiPrivacyPreview, checkPrivacyRuleEntry} = await import('./browser-ai-privacy-regressions.mjs');
      await checkAiPrivacyPreview(page);
      await checkPrivacyRuleEntry(page);
    },
  },
  'agent-help': simpleSuite('./browser-agent-help-regressions.mjs', 'checkAgentHelpMenus', 'agent-help regressions', false),
  'ai-history': simpleSuite('./browser-ai-history-regressions.mjs', 'checkAiHistoryExport', 'AI history regressions', false),
  'writing-assistant': simpleSuite('./browser-writing-assistant-regressions.mjs', 'checkWritingAssistantCorrections', 'writing-assistant regressions', false),
  'exit-edit-scroll': simpleSuite('./browser-scroll-regressions.mjs', 'checkExitEditScroll', 'exit-edit scroll regressions', false),
  [SHARED_AI_CHAT_SUITE]: {
    modules: ['./browser-shared-ai-chat-regressions.mjs'],
    isolated: true,
    label: 'one AI conversation across views regressions',
    async run({page, browser}) {
      const {checkSharedAiChat} = await import('./browser-shared-ai-chat-regressions.mjs');
      await checkSharedAiChat(page, browser);
    },
  },
  'edit-locks': {
    modules: ['./browser-edit-locks-regressions.mjs'],
    isolated: true,
    label: 'edit locks across views regressions',
    async run({page, browser}) {
      const {checkEditLocks} = await import('./browser-edit-locks-regressions.mjs');
      await checkEditLocks(page, browser);
    },
  },
  'live-changes': {
    modules: ['./browser-live-changes-regressions.mjs'],
    isolated: true,
    label: 'live changes from other views regressions',
    async run({page, browser}) {
      const {checkLiveChanges} = await import('./browser-live-changes-regressions.mjs');
      await checkLiveChanges(page, browser);
    },
  },
  'move-to-bottom': simpleSuite('./browser-move-to-bottom-regressions.mjs', 'checkMoveToBottom', 'move to bottom regressions', false),
  'click-while-editing': simpleSuite('./browser-click-while-editing-regressions.mjs', 'checkClickWhileEditing', 'click while editing regressions', false),
  'markdown-export': simpleSuite('./browser-markdown-export-regressions.mjs', 'checkMarkdownExport', 'markdown export regressions', false),
  'link-drop': simpleSuite('./browser-link-drop-regressions.mjs', 'checkLinkDrop', 'link drop regressions', false),
  'leaving': simpleSuite('./browser-leaving-regressions.mjs', 'checkLeaving', 'leaving the page regressions', false),
  'connection-drop': {
    modules: ['./browser-connection-drop-regressions.mjs'],
    isolated: true,
    label: 'connection drop regressions',
    async run({page, restartServer}) {
      const {checkConnectionDrop} = await import('./browser-connection-drop-regressions.mjs');
      await checkConnectionDrop(page, restartServer);
    },
  },
  'session-timeout': {
    modules: ['./browser-session-timeout-regressions.mjs'],
    isolated: true,
    label: 'session timeout regressions',
    async run({page, browser}) {
      const {checkSessionTimeout} = await import('./browser-session-timeout-regressions.mjs');
      await checkSessionTimeout(page, browser);
    },
  },
  'list-edges': simpleSuite('./browser-list-edge-regressions.mjs', 'checkListEdges', 'list edge regressions', false),
  'sorted-tabs': simpleSuite('./browser-sorted-tab-regressions.mjs', 'checkSortedTabs', 'sorted tab regressions', false),
  'search-delivery': simpleSuite('./browser-search-delivery.mjs', 'checkSearchDelivery', 'search delivery regressions', true),
  'search-input': {
    modules: ['./browser-search-input-regressions.mjs'],
    isolated: false,
    label: 'search input regressions',
    async run({page}) {
      const {checkSearchInputRejected, checkSearchBarMenu, checkDateRange, checkFileFilter, checkOpenQuoteSearch} = await import('./browser-search-input-regressions.mjs');
      await checkSearchInputRejected(page);
      await checkSearchBarMenu(page);
      await checkDateRange(page);
      await checkFileFilter(page);
      await checkOpenQuoteSearch(page);
    },
  },
  'dictation-paste': simpleSuite('./browser-dictation-paste-regressions.mjs', 'checkDictationPaste', 'dictation paste regressions', false),
  'file-drop-previews': simpleSuite('./browser-file-drop-preview-regressions.mjs', 'checkFileDropPreviews', 'file drop preview regressions', false),
  'error-card': {
    modules: ['./browser-error-card-regressions.mjs'],
    isolated: false,
    expectPageErrors: true,
    label: 'error card regressions',
    async run({page}) {
      const {checkErrorCard} = await import('./browser-error-card-regressions.mjs');
      await checkErrorCard(page);
    },
  },
  'ai-setup': simpleSuite('./browser-ai-setup-regressions.mjs', 'checkAiSetup', 'AI setup regressions', false),
  'busy-pointer': simpleSuite('./browser-busy-pointer-regressions.mjs', 'checkBusyPointer', 'busy pointer regressions', false),
  'image-menu': simpleSuite('./browser-image-menu-regressions.mjs', 'checkImageMenu', 'image menu regressions', false),
  'image-resize-caret': simpleSuite('./browser-image-resize-caret-regressions.mjs', 'checkImageResizeCaret', 'image resize caret regressions', false),
  'tag-relationships': simpleSuite('./browser-tag-relationship-regressions.mjs', 'checkTagRelationships', 'tag relationship regressions', false),
  'find-in-list': simpleSuite('./browser-find-in-list-regressions.mjs', 'checkFindInList', 'find in list regressions', false),
  'tag-suggestion-menu': simpleSuite('./browser-tag-suggestion-menu-regressions.mjs', 'checkTagSuggestionMenu', 'tag suggestion menu regressions', false),
  'paste-formats': simpleSuite('./browser-paste-format-regressions.mjs', 'checkPasteFormats', 'paste format regressions', false),
  'export-print': {
    modules: ['./browser-export-print-regressions.mjs'],
    isolated: true,
    label: 'export and print regressions',
    async run({browser, page}) {
      const {checkExportAndPrint} = await import('./browser-export-print-regressions.mjs');
      await checkExportAndPrint(browser, page);
    },
  },
  'delete-warning': simpleSuite('./browser-delete-warning-regressions.mjs', 'checkDeleteWarning', 'delete warning regressions', false),
  'palette-activation': simpleSuite('./browser-palette-activation-regressions.mjs', 'checkPaletteActivation', 'palette activation regressions', false),
  'reference-views': simpleSuite('./browser-reference-view-regressions.mjs', 'checkReferenceViews', 'reference view regressions', false),
  'search-highlight': simpleSuite('./browser-search-highlight-regressions.mjs', 'checkSearchHighlight', 'search highlight regressions', false),
  'picture-drag': simpleSuite('./browser-picture-drag-regressions.mjs', 'checkPictureDrag', 'picture drag regressions', false),
  'diagram-clicks': simpleSuite('./browser-diagram-click-regressions.mjs', 'checkDiagramClicks', 'diagram click regressions', false),
  'file-link-clicks': simpleSuite('./browser-file-link-click-regressions.mjs', 'checkFileLinkClicks', 'file link click regressions', false),
  'search-links': simpleSuite('./browser-search-link-regressions.mjs', 'checkSearchLinks', 'search link regressions', false),
  'task-boxes': simpleSuite('./browser-task-box-regressions.mjs', 'checkTaskBoxes', 'task box regressions', false),
  'super-tags': simpleSuite('./browser-super-tag-regressions.mjs', 'checkSuperTags', 'super tag regressions', false),
  'ontology-search': simpleSuite('./browser-ontology-search-regressions.mjs', 'checkOntologySearch', 'ontology search regressions', false),
  'typing-after-move': {
    modules: ['./browser-typing-after-move-regressions.mjs', './browser-move-requests-regressions.mjs'],
    isolated: false,
    label: 'typing after move regressions',
    async run({page}) {
      const {checkTypingAfterMove} = await import('./browser-typing-after-move-regressions.mjs');
      const {checkMoveRequests} = await import('./browser-move-requests-regressions.mjs');
      await checkTypingAfterMove(page);
      await checkMoveRequests(page);
    },
  },
  'new-note': simpleSuite('./browser-new-note-requests-regressions.mjs', 'checkNewNoteRequests', 'new note regressions', false),
  'context-requests': simpleSuite('./browser-context-requests-regressions.mjs', 'checkContextRequests', 'search context request regressions', false),
  'action-requests': simpleSuite('./browser-action-requests-regressions.mjs', 'checkActionRequests', 'action request regressions', false),
  'slow-answers': simpleSuite('./browser-slow-answer-regressions.mjs', 'checkSlowAnswers', 'slow answer regressions', false),
  'input-target': {
    ...simpleSuite('./browser-input-target-regressions.mjs', 'checkInputTarget', 'input target regressions', false),
    isolated: true,
  },
  'tag-bar-suggestions': simpleSuite('./browser-tag-bar-suggestion-regressions.mjs', 'checkTagBarSuggestions', 'tag bar suggestion regressions', false),
  'search-suggestions': simpleSuite('./browser-search-suggestion-regressions.mjs', 'checkSearchSuggestions', 'search suggestion regressions', false),
  'ai-chat-refusal': simpleSuite('./browser-ai-chat-refusal-regressions.mjs', 'checkAiChatRefusal', 'AI chat refusal regressions', false),
  'ai-chat-summary': simpleSuite('./browser-ai-chat-summary-regressions.mjs', 'checkAiChatSummary', 'AI chat summary regressions', false),
  'restore-session': {
    ...simpleSuite('./browser-restore-session-regressions.mjs', 'checkRestoreSession', 'restore session regressions', false),
    isolated: true,
  },
  'tab-switching': simpleSuite('./browser-tab-switch-regressions.mjs', 'checkTabSwitching', 'tab switching regressions', false),
  'floating-controls': simpleSuite('./browser-floating-control-regressions.mjs', 'checkFloatingControlsWhileEditing', 'floating control regressions', false),
  'reminder-surface': {
    modules: ['./browser-reminder-surface-regressions.mjs'],
    isolated: false,
    label: 'reminder surface regressions',
    async run({page}) {
      const {checkReminderSurfaceWhileEditing, checkReminderCardsBehindDialogs} = await import('./browser-reminder-surface-regressions.mjs');
      await checkReminderSurfaceWhileEditing(page);
      await checkReminderCardsBehindDialogs(page);
    },
  },
  'backup-reminder': simpleSuite('./browser-backup-reminder-regressions.mjs', 'checkBackupReminder', 'backup reminder regressions', false),
  'vault-time-zone': simpleSuite('./browser-vault-time-zone-regressions.mjs', 'checkVaultTimeZone', 'vault time zone regressions', false),
  'dialog-buttons': simpleSuite('./browser-dialog-button-regressions.mjs', 'checkDialogButtons', 'dialog button regressions', false),
  'tag-dialog-lists': simpleSuite('./browser-tag-dialog-list-regressions.mjs', 'checkTagDialogLists', 'tag dialog list regressions', false),
  'dialog-keys': simpleSuite('./browser-dialog-key-regressions.mjs', 'checkDialogKeys', 'dialog key regressions', false),
  'ai-tagging-dialogs': simpleSuite('./browser-ai-tagging-dialog-regressions.mjs', 'checkAiTaggingDialogs', 'AI tagging dialog regressions', false),
  'progress-cards': simpleSuite('./browser-progress-card-regressions.mjs', 'checkProgressCards', 'progress card regressions', false),
  'field-messages': simpleSuite('./browser-field-message-regressions.mjs', 'checkFieldMessages', 'field message regressions', false),
  'error-dialogs': simpleSuite('./browser-error-dialog-regressions.mjs', 'checkErrorDialogs', 'error dialog regressions', false),
  'credential-links': simpleSuite('./browser-credential-link-regressions.mjs', 'checkCredentialLinks', 'credential link regressions', false),
  'reference-suggestions': simpleSuite('./browser-reference-suggestion-regressions.mjs', 'checkReferenceSuggestions', 'reference suggestion regressions', false),
  'refresh-in-flight': simpleSuite('./browser-refresh-in-flight-regressions.mjs', 'checkRefreshInFlight', 'refresh in flight regressions', false),
  'robot-corner': simpleSuite('./browser-robot-corner-regressions.mjs', 'checkRobotCorner', 'robot corner regressions', false),
  'right-edge': simpleSuite('./browser-right-edge-regressions.mjs', 'checkRightEdge', 'right edge regressions', false),
  'link-icons': simpleSuite('./browser-link-icon-regressions.mjs', 'checkLinkIcons', 'link icon regressions', false),
  'diagram-copies': simpleSuite('./browser-diagram-copy-regressions.mjs', 'checkDiagramCopies', 'diagram copy regressions', false),
  'view-commands': simpleSuite('./browser-view-command-regressions.mjs', 'checkViewCommands', 'view command regressions', false),
  'floating-drag': simpleSuite('./browser-floating-drag-regressions.mjs', 'checkFloatingDrag', 'floating drag regressions', false),
  'floating-edit': simpleSuite('./browser-floating-edit-regressions.mjs', 'checkFloatingEdit', 'floating edit regressions', false),
  'section-links': simpleSuite('./browser-section-link-regressions.mjs', 'checkSectionLinks', 'section link regressions', false),
  'gallery': simpleSuite('./browser-gallery-regressions.mjs', 'checkGallery', 'gallery regressions', false),
  'referenced-by-badge': simpleSuite('./browser-referenced-by-badge-regressions.mjs', 'checkReferencedByBadge', 'referenced by badge regressions', false),
  'edit-previews': simpleSuite('./browser-edit-preview-regressions.mjs', 'checkEditPreviews', 'edit preview regressions', false),
  'find-in-files': simpleSuite('./browser-find-in-file-regressions.mjs', 'checkFindInFiles', 'find in file regressions', false),
  'find-in-diagrams': simpleSuite('./browser-find-in-diagram-regressions.mjs', 'checkFindInDiagrams', 'find in diagram regressions', false),
  'image-sizes': simpleSuite('./browser-image-size-regressions.mjs', 'checkImageSizes', 'image size regressions', false),
  'background-work': simpleSuite('./browser-background-work-regressions.mjs', 'checkBackgroundWork', 'background work regressions', false),
  'view-change-top': simpleSuite('./browser-view-change-top-regressions.mjs', 'checkViewChangeTop', 'view change top regressions', false),
  'file-size-sort': simpleSuite('./browser-file-size-sort-regressions.mjs', 'checkFileSizeSort', 'file size sort regressions', false),
  'folder-drops': simpleSuite('./browser-folder-drop-regressions.mjs', 'checkFolderDrops', 'folder drop regressions', false),
  'file-drop-notes': simpleSuite('./browser-file-drop-note-regressions.mjs', 'checkFileDropNotes', 'file drop note regressions', false),
  'folder-note-drag': simpleSuite('./browser-folder-note-drag-regressions.mjs', 'checkFolderNoteDrag', 'folder note drag regressions', false),
  'folder-context': simpleSuite('./browser-folder-context-regressions.mjs', 'checkFolderContext', 'folder context regressions', false),
  'delete-trim': simpleSuite('./browser-delete-trim-regressions.mjs', 'checkDeleteTrim', 'delete trim regressions', false),
  'problem-reports': simpleSuite('./browser-problem-report-regressions.mjs', 'checkProblemReports', 'problem report regressions', false),
  'password-audit': simpleSuite('./browser-password-audit-regressions.mjs', 'checkPasswordAudit', 'password audit regressions', false),
  'password-entry': simpleSuite('./browser-password-entry-regressions.mjs', 'checkPasswordEntry', 'password entry regressions', false),
  'edge-tabs': simpleSuite('./browser-edge-tab-regressions.mjs', 'checkEdgeTabs', 'edge tab regressions', false),
  'folded-files': simpleSuite('./browser-folded-file-regressions.mjs', 'checkFoldedFiles', 'folded file regressions', false),
  'file-text-snippets': simpleSuite('./browser-file-text-snippet-regressions.mjs', 'checkFileTextSnippets', 'file text snippet regressions', false),
  'email-files': simpleSuite('./browser-email-file-regressions.mjs', 'checkEmailFiles', 'email file regressions', false),
  'markdown-tables': simpleSuite('./browser-markdown-table-regressions.mjs', 'checkMarkdownTables', 'markdown table regressions', false),
  'view-menu': simpleSuite('./browser-view-menu-regressions.mjs', 'checkViewMenu', 'view menu regressions', false),
  'floating-messages': simpleSuite('./browser-floating-message-regressions.mjs', 'checkFloatingMessages', 'floating message regressions', false),
  'phone': {
    modules: ['./browser-phone-regressions.mjs'],
    isolated: true,
    label: 'phone regressions',
    async run({browser, page, browserName, origin}) {
      if (browserName === 'firefox') {
        console.log(`SKIPPED phone regressions in ${await browser.version()}: Firefox cannot emulate a phone (no touch input)`);
        return {skipped: true};
      }
      const {checkPhone} = await import('./browser-phone-regressions.mjs');
      await checkPhone(browser, page, origin);
    },
  },
  'login-logo': {
    modules: ['./browser-login-logo-regressions.mjs', './browser-login-loading-line-regressions.mjs'],
    isolated: true,
    label: 'login logo regressions',
    async run({browser, page, origin}) {
      const {checkLoginLogo} = await import('./browser-login-logo-regressions.mjs');
      const {checkLoginLoadingLine} = await import('./browser-login-loading-line-regressions.mjs');
      await checkLoginLogo(browser, page, origin);
      await checkLoginLoadingLine(browser, origin);
    },
  },
  'stats-tags': simpleSuite('./browser-stats-tag-regressions.mjs', 'checkStatsTags', 'stats tag regressions', false),
  'palette-order': {
    modules: ['./browser-palette-order-regressions.mjs', './browser-menu-look-regressions.mjs'],
    isolated: false,
    label: 'palette order regressions',
    async run({page}) {
      const {checkPaletteOrder} = await import('./browser-palette-order-regressions.mjs');
      const {checkMenuLook} = await import('./browser-menu-look-regressions.mjs');
      await checkPaletteOrder(page);
      await checkMenuLook(page);
    },
  },
  'theme-fade': {
    modules: ['./browser-theme-fade-regressions.mjs', './browser-saved-layout-at-reload-regressions.mjs'],
    isolated: false,
    label: 'theme fade regressions',
    async run({page}) {
      const {checkThemeFade} = await import('./browser-theme-fade-regressions.mjs');
      const {checkSavedLayoutAtReload} = await import('./browser-saved-layout-at-reload-regressions.mjs');
      await checkThemeFade(page);
      await checkSavedLayoutAtReload(page);
    },
  },
  'skin': simpleSuite('./browser-skin-regressions.mjs', 'checkSkin', 'skin regressions', false),
  'mermaid-fold': simpleSuite('./browser-mermaid-fold-regressions.mjs', 'checkMermaidFold', 'mermaid fold regressions', false),
  'login-fade': simpleSuite('./browser-login-fade-regressions.mjs', 'checkLoginFade', 'login fade regressions', false),
  'collapse-outlines': simpleSuite('./browser-collapse-outline-regressions.mjs', 'checkCollapseOutlines', 'collapse outline regressions', false),
  'editable-embeds': simpleSuite('./browser-editable-embed-regressions.mjs', 'checkEditableEmbeds', 'editable embed regressions', false),
  'click-caret': simpleSuite('./browser-click-caret-regressions.mjs', 'checkClickCaret', 'click caret regressions', false),
  'fold-arrows': {
    modules: ['./browser-fold-arrow-regressions.mjs'],
    isolated: true,
    label: 'fold arrow regressions',
    async run({browser, page}) {
      const {checkFoldArrows} = await import('./browser-fold-arrow-regressions.mjs');
      await checkFoldArrows(browser, page);
    },
  },
  'note-paste': simpleSuite('./browser-note-paste-regressions.mjs', 'checkNotePaste', 'note paste regressions', false),
  'url-cleaning': simpleSuite('./browser-url-cleaning-regressions.mjs', 'checkUrlCleaning', 'URL cleaning regressions', false),
  'robot-proposals': simpleSuite('./browser-robot-proposal-regressions.mjs', 'checkRobotProposals', 'robot proposal count regressions', false),
  'ai-note-tags': simpleSuite('./browser-ai-note-tag-regressions.mjs', 'checkAiNoteTagSuggestions', 'Suggest Tags with AI regressions', false),
});
