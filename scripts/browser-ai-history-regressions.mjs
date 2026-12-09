import assert from 'node:assert/strict';

export async function checkAiHistoryExport(page) {
  const empty = await page.evaluate(async () => {
    const {loadAiHistory} = await import('/static/js/modules/ai-chat/ai-chat-api.js');
    return await loadAiHistory();
  });
  assert.deepEqual(empty, []);
  const pairs = [
    [{request: {messages: [{role: 'user', content: 'First turn'}]}}, {status: 'complete', response: 'First answer'}],
    [{request: {messages: [{role: 'user', content: 'Second turn'}]}}, {status: 'error', response: 'Partial answer'}],
  ];
  const downloaded = await page.evaluate(async (recordedPairs) => {
    const {AgentDebugView} = await import('/static/js/modules/ai-chat/ai-agent-debug-view.js');
    await AgentDebugView.init();
    const originalFetch = window.fetch;
    const originalCreateUrl = URL.createObjectURL;
    const originalClick = HTMLAnchorElement.prototype.click;
    let blob;
    let filename;
    window.fetch = async (url, options) => {
      if (String(url).endsWith('/ai/history')) {
        if (options.cache !== 'no-store') throw new Error('History export must bypass caches');
        return new Response(JSON.stringify(recordedPairs), {headers: {'content-type': 'application/json'}});
      }
      return originalFetch(url, options);
    };
    URL.createObjectURL = (value) => {
      blob = value;
      return originalCreateUrl(value);
    };
    HTMLAnchorElement.prototype.click = function () { filename = this.download; };
    try {
      document.getElementById('ai-chat-export-history').click();
      // Asked each frame until the download starts, up to a second (here, not at the top of the
      // file: this runs in the page).
      const DOWNLOAD_STARTS_WITHIN_MS = 1000;
      const deadline = performance.now() + DOWNLOAD_STARTS_WITHIN_MS;
      while (!filename && performance.now() < deadline) {
        await new Promise(resolve => requestAnimationFrame(resolve));
      }
      if (!filename) throw new Error('Export button did not initiate a download');
      return {filename, pairs: JSON.parse(await blob.text())};
    } finally {
      window.fetch = originalFetch;
      URL.createObjectURL = originalCreateUrl;
      HTMLAnchorElement.prototype.click = originalClick;
    }
  }, pairs);
  assert.match(downloaded.filename, /^metalist-llm-history-\d+\.json$/);
  assert.deepEqual(downloaded.pairs, pairs);
  console.log('PASS session history endpoint and LLM input/output pair export button');
  await checkHeaderShowsThreeButtons(page);
}

// The chat's header holds Clear, settings and close (the maintainer, 2026-12-06): the developer
// tools (the diagnostics eye, $, the history export, Agent Debug) show only while Show AI
// Developer Tools is on, off by default. The $ also needs development, and the suites run
// MetaList as production, so it stays hidden here.
async function checkHeaderShowsThreeButtons(page) {
  const shown = await page.evaluate(async () => {
    const {AiChatPanel} = await import('/static/js/modules/ai-chat/ai-chat-panel-controller.js');
    const {CommandPalette} = await import('/static/js/modules/command-palette/command-palette-controller.js');
    const headerButtons = () => [...document.querySelectorAll('.ai-chat-header-actions button')]
      .filter(button => button.getClientRects().length > 0).map(button => button.id);
    const wasShown = document.body.classList.contains('pref-show-ai-chat');
    if (!wasShown) await AiChatPanel._setVisible(true);
    const byDefault = headerButtons();
    await CommandPalette.applyPreference('pref.ai.show_developer_tools', true);
    const withTools = headerButtons();
    await CommandPalette.applyPreference('pref.ai.show_developer_tools', false);
    const toolsOffAgain = headerButtons();
    if (!wasShown) await AiChatPanel._setVisible(false);
    return {byDefault, withTools, toolsOffAgain};
  });
  const three = ['ai-chat-clear', 'ai-chat-settings', 'ai-chat-close'];
  assert.deepEqual(shown, {
    byDefault: three,
    withTools: ['ai-chat-diagnostics-toggle', 'ai-chat-export-history', 'ai-chat-debug', ...three],
    toolsOffAgain: three,
  });
  console.log('PASS the AI chat header shows Clear, settings and close, and the developer tools while they are on');
}
