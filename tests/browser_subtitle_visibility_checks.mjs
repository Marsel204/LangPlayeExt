// Real DOM/CSS and trusted keyboard/fullscreen checks, called by browser_custom_ai.mjs.
// Uses the production bundle in a YouTube-shaped fixture on an extension page.
// Only caption/translation network responses and playback cues are controlled.
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { checkSenseiChat } from './browser_sensei_chat_checks.mjs';

export async function checkSubtitleVisibility({ root, evaluate, rpc, sessionId, routerUrl }) {
  const [content, css, wanakana] = await Promise.all([
    readFile(path.join(root, 'content.js'), 'utf8'),
    readFile(path.join(root, 'content.css'), 'utf8'),
    readFile(path.join(root, 'lib/wanakana.min.js'), 'utf8'),
  ]);
  // This fixture runs on an extension page; model the YouTube host identity
  // as well as its DOM. Live-origin injection is checked by browser_captions_youtube.
  const fixtureContent = content
    .replace(/function isYouTubePage\(\) \{[\s\S]*?\n  \}/, 'function isYouTubePage() { return true; }')
    .replace("return url.pathname === '/watch' ? new URLSearchParams(window.location.search).get('v') : null;", "return new URLSearchParams(window.location.search).get('v');");
  const instrumented = fixtureContent.replace(/\}\)\(\);\s*$/, `
    window.visibilityTestApi = {
      injectUI, checkAndInitVideo,
      setTimeline(cues) {
        activeVideoEl = document.querySelector('video');
        subtitleTimeline = cues;
        currentSubIndex = -1;
        onTimeUpdate();
      }
    };
  })();`);
  await evaluate(`(async () => {
    await chrome.storage.local.set({ linguaplay_reading_mode: 'furigana', linguaplay_panel_collapsed: true, linguaplay_app_enabled: true });
    document.head.querySelectorAll('link[rel="stylesheet"]').forEach(el => el.remove());
    document.body.innerHTML = '<main><div id="movie_player" class="html5-video-player"><video></video><div class="ytp-caption-window-container"><div class="caption-window"><span class="ytp-caption-segment">猫がいる</span></div></div></div><aside id="secondary"><section id="mix-card"><details id="mix-details" open><summary>YouTube Mix</summary><div style="height:220px">Playlist tracks</div></details></section><div id="secondary-inner"><div id="related">Recommended videos</div></div></aside></main>';
    const style = document.createElement('style');
    style.textContent = ${JSON.stringify(css)} + 'body {margin:0;background:#171526;} main {display:flex;gap:20px;padding:20px;} #movie_player {position:relative;width:900px;height:510px;background:#252039;flex-shrink:0;} #secondary {width:360px;display:flex;flex-direction:column;color:white;} #mix-card {padding:12px;background:#302b45;border-radius:12px;margin-bottom:16px;} video {width:100%;height:100%;} .ytp-caption-window-container {position:absolute;bottom:100px;color:white;}';
    style.textContent += '.ytp-chrome-bottom {position:absolute;bottom:8px;left:12px;right:12px;height:40px;} .ytp-right-controls {float:right;height:100%;} .ytp-button {display:inline-flex;align-items:center;justify-content:center;width:40px;height:100%;border:0;background:transparent;color:white;vertical-align:top;} .ytp-autohide .ytp-chrome-bottom {opacity:0;pointer-events:none;}';
    style.textContent += '@media(max-width:760px){main{display:block;padding:10px}#movie_player{width:100%;height:220px}#secondary{width:100%;margin-top:12px}}';
    document.head.appendChild(style);
    window.playerEvents = [];
    const player = document.getElementById('movie_player');
    window.mountControls = (includeCC = true) => {
      const bar = document.createElement('div');
      bar.className = 'ytp-chrome-bottom';
      bar.innerHTML = '<div class="ytp-right-controls">' + (includeCC ? '<button class="ytp-button ytp-subtitles-button" title="Subtitles" aria-pressed="true">CC</button>' : '') + '<button class="ytp-button ytp-settings-button" title="Settings">⚙</button><button class="ytp-button ytp-fullscreen-button" title="Fullscreen">⛶</button></div>';
      document.getElementById('movie_player').appendChild(bar);
      const cc = bar.querySelector('.ytp-subtitles-button');
      cc?.addEventListener('click', () => {
        const enabled = cc.getAttribute('aria-pressed') !== 'true';
        cc.setAttribute('aria-pressed', String(enabled));
        document.querySelector('.ytp-caption-window-container').hidden = !enabled;
      });
    };
    ['click', 'keydown', 'keyup', 'pointerdown', 'pointerup', 'wheel', 'touchmove'].forEach(name => player.addEventListener(name, () => window.playerEvents.push(name)));
    window.translationResolvers = [];
    window.completeTranslation = () => window.translationResolvers.splice(0).forEach(resolve => resolve({success:true,translation:'A cat is here'}));
    window.chatRequests = [];
    const nativeSendMessage = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (message, callback) => {
      if (message.action === 'TRANSLATE_JAPANESE') {
        window.translationResolvers.push(callback);
        return;
      }
      if (message.action === 'FETCH_BACKEND_CAPTIONS') {
        const result = {success:true,vtt:'WEBVTT\\n\\n00:00:00.000 --> 00:00:02.000\\n犬がいる\\n'};
        if (callback) { callback(result); return; }
        return Promise.resolve(result);
      }
      if (message.action === 'CALL_9ROUTER_AI' && !message.isJson) {
        window.chatRequests.push({ body: message, resolve: callback });
        return;
      }
      return nativeSendMessage(message, callback);
    };
    window.fetch = (url, options) => {
      if (url.includes('translate.googleapis.com')) {
        return new Promise(resolve => window.translationResolvers.push(resolve));
      }
      return Promise.resolve({ok:false,json:async () => ({}),text:async () => ''});
    };
  })()`);
  await evaluate(wanakana);
  await evaluate(instrumented);
  await evaluate('window.visibilityTestApi.injectUI()');
  assert.equal(await evaluate('document.getElementById("linguaplay-yt-controls")'), null, 'Buttons stay detached until native controls are available');
  await evaluate('window.mountControls(); window.dispatchEvent(new Event("resize")); window.savedGroup = document.getElementById("linguaplay-yt-controls")');
  await evaluate('document.querySelector(".ytp-caption-segment").textContent = "猫がいる"');

  async function waitFor(expression, attempts = 50) {
    for (let i = 0; i < attempts; i++) {
      if (await evaluate(expression)) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    assert.fail(`Timed out waiting for ${expression}; state: ${JSON.stringify(await state())}`);
  }
  const stateExpression = `(() => {
    const button = document.getElementById('linguaplay-visibility-toggle');
    const display = selector => getComputedStyle(document.querySelector(selector)).display;
    const box = button.getBoundingClientRect();
    const playerBox = document.getElementById('movie_player').getBoundingClientRect();
    const panel = document.getElementById('linguaplay-yt-widget');
    const panelBox = panel.getBoundingClientRect();
    const nativeBar = document.querySelector('.ytp-chrome-bottom');
    const settings = document.getElementById('linguaplay-toggle-trigger');
    const buttonStyle = getComputedStyle(button);
    return {
      pressed: button.getAttribute('aria-pressed'), label: button.getAttribute('aria-label'), title: button.title,
      overlay: display('#linguaplay-yt-tokens-overlay'), drawer: display('#linguaplay-yt-drawer'),
      button: display('#linguaplay-visibility-toggle'), toolbar: getComputedStyle(panel).display === 'none' ? 'none' : display('#linguaplay-yt-bar'),
      settings: display('#linguaplay-toggle-trigger'), expanded: settings.getAttribute('aria-expanded'),
      nativeBarOpacity: getComputedStyle(nativeBar).opacity,
      color: buttonStyle.color, background: buttonStyle.backgroundColor, radius: buttonStyle.borderRadius, shadow: buttonStyle.boxShadow,
      buttonWidth: box.width, nativeWidth: document.querySelector('.ytp-settings-button').getBoundingClientRect().width,
      panelInside: panelBox.left >= playerBox.left && panelBox.right <= playerBox.right,
      panelAboveBar: panelBox.bottom <= nativeBar.getBoundingClientRect().top,
      panelOverflow: panel.scrollWidth > panel.clientWidth,
      eye: display('.linguaplay-eye-open'), eyeOff: display('.linguaplay-eye-off'),
      nativeOpacity: getComputedStyle(document.querySelector('.ytp-caption-window-container')).opacity,
      fallbackOpacity: getComputedStyle(document.querySelector('.caption-window')).opacity,
      tokens: document.getElementById('linguaplay-yt-tokens').textContent,
      translation: document.getElementById('lp-sentence-en').textContent,
      playerEvents: window.playerEvents,
      insidePlayer: box.left >= playerBox.left && box.right <= playerBox.right && box.top >= playerBox.top && box.bottom <= playerBox.bottom
    };
  })()`;
  const state = () => evaluate(stateExpression);
  const click = id => evaluate(`document.getElementById(${JSON.stringify(id)}).click()`);
  async function checkStudyScrolling(inPlayer) {
    await evaluate(`(() => {
      document.body.style.minHeight = '2500px';
      window.scrollTo(0, 0);
      const drawer = document.getElementById('linguaplay-yt-drawer');
      const filler = document.createElement('div');
      filler.id = 'scroll-test-content';
      filler.style.height = '1800px';
      drawer.insertBefore(filler, drawer.querySelector('.lp-study-footer'));
      drawer.scrollTop = 0;
      window.playerEvents = [];
    })()`);
    async function wheel(deltaY) {
      const point = await evaluate(`(() => {
        const box = document.getElementById('linguaplay-yt-drawer').getBoundingClientRect();
        return {x: box.left + box.width / 2, y: box.top + box.height / 2};
      })()`);
      await rpc('Input.dispatchMouseEvent', {type:'mouseWheel', ...point, deltaX:0, deltaY}, sessionId);
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    try {
      await wheel(160);
      assert.ok(await evaluate('document.getElementById("linguaplay-yt-drawer").scrollTop > 0'), 'Wheel input still scrolls the study content');
      if (inPlayer) {
        assert.equal(await evaluate('window.playerEvents.includes("wheel")'), false, 'Scrolling Study must not trigger the fullscreen player recommendations');
      }
      await evaluate('document.getElementById("linguaplay-yt-drawer").scrollTop = 100000');
      await wheel(400);
      assert.equal(await evaluate('window.scrollY'), 0, 'Scrolling past the end of Study must not move the YouTube page');
      await evaluate('document.getElementById("linguaplay-yt-drawer").scrollTop = 0');
      await wheel(-400);
      assert.equal(await evaluate('window.scrollY'), 0, 'Scrolling above Study must stay within the panel');
    } finally {
      await evaluate(`document.getElementById('scroll-test-content').remove(); document.body.style.removeProperty('min-height'); window.scrollTo(0, 0);`);
    }
  }
  // The actual live-caption MutationObserver populates the overlay.
  await waitFor('document.getElementById("linguaplay-yt-tokens").textContent.includes("猫")');
  let current = await state();
  assert.equal(current.button, 'flex');
  assert.equal(current.toolbar, 'none');
  assert.equal(current.overlay, 'flex');
  assert.equal(current.nativeOpacity, '0', 'The visible Japanese overlay replaces native captions');
  assert.equal(current.fallbackOpacity, '0');
  assert.equal(current.drawer, 'none');
  assert.equal(current.eyeOff, 'none');
  assert.equal(current.insidePlayer, true);
  assert.equal(current.color, 'rgb(255, 255, 255)');
  assert.equal(current.background, 'rgba(0, 0, 0, 0)');
  assert.equal(current.radius, '0px');
  assert.equal(current.shadow, 'none');
  assert.equal(current.buttonWidth, current.nativeWidth);
  assert.equal(await evaluate('document.getElementById("linguaplay-yt-controls").nextElementSibling.classList.contains("ytp-subtitles-button")'), true);
  assert.deepEqual(await evaluate('Array.from(document.getElementById("linguaplay-yt-controls").children, el => el.id)'), ['linguaplay-visibility-toggle', 'linguaplay-sub-status', 'linguaplay-toggle-trigger']);
  await evaluate('document.querySelector(".linguaplay-yt-token").click()');
  assert.notEqual((await state()).drawer, 'none');
  if (routerUrl) {
    await evaluate(`chrome.storage.local.set({linguaplay_9router_url:${JSON.stringify(routerUrl + '/v1')}})`);
    const started = Date.now();
    await evaluate('document.getElementById("lp-ai-btn").focus()');
    await click('lp-ai-btn');
    assert.equal(await evaluate('document.getElementById("lp-ai-loading").style.display'), 'block');
    await waitFor('document.getElementById("lp-ai-loading").style.display === "none"', 400);
    assert.match(await evaluate('document.getElementById("lp-ai-results").textContent'), /9ROUTER \(study-combo\) BREAKDOWN/, 'A slow router analysis must reach the drawer instead of timing out');
    assert.ok(Date.now() - started >= 32000);
    assert.equal(await evaluate('document.getElementById("lp-ai-results").textContent.includes("AI Analysis Notice")'), false);
    assert.deepEqual(await evaluate('[...document.querySelectorAll("#lp-ai-results h3")].map(el => el.textContent)'), ['Meaning', 'How it works', 'Main takeaway']);
    assert.equal(await evaluate('document.querySelector("#lp-ai-results details").open'), false, 'Vocabulary stays optional');
    assert.equal(await evaluate('[...document.querySelectorAll("#lp-ai-results ruby")].some(el => el.firstChild.textContent === "触れ合う" && el.querySelector("rt").textContent === "fureau")'), true, 'Introduced grammar forms get romaji, too');
    assert.equal(await evaluate('document.activeElement.id'), 'lp-ai-results', 'The completed explanation receives focus');
    if (process.env.EXPLANATION_SCREENSHOT_DIR) {
      await mkdir(process.env.EXPLANATION_SCREENSHOT_DIR, {recursive:true});
      for (const width of [1440, 420]) {
        await rpc('Emulation.setDeviceMetricsOverride', {width,height:1000,deviceScaleFactor:1,mobile:false}, sessionId);
        await evaluate(`document.getElementById('linguaplay-yt-drawer').scrollTop = Math.max(0, document.getElementById('lp-ai-results').offsetTop - 56)`);
        assert.equal(await evaluate('(()=>{const el=document.getElementById("lp-ai-results");return el.scrollWidth<=el.clientWidth})()'), true, `Explanation fits at ${width}px`);
        assert.equal(await evaluate('(()=>{const box=document.getElementById("lp-ai-results").getBoundingClientRect();return box.left>=0&&box.right<=innerWidth})()'), true, `Explanation is inside the viewport at ${width}px`);
        assert.equal(await evaluate('(()=>{const last=document.querySelector(".lp-sentence-explanation section:last-of-type").getBoundingClientRect();const footer=document.querySelector(".lp-study-footer").getBoundingClientRect();return last.bottom<=footer.top})()'), true, `Takeaway is visible without scrolling at ${width}px`);
        const {data} = await rpc('Page.captureScreenshot', {format:'png'}, sessionId);
        await writeFile(path.join(process.env.EXPLANATION_SCREENSHOT_DIR, `explanation-${width}.png`), Buffer.from(data,'base64'));
      }
      await rpc('Emulation.clearDeviceMetricsOverride', {}, sessionId);
    }

    await evaluate(`(() => {
      const filler = document.createElement('div');
      filler.id = 'analysis-scroll-content';
      filler.style.height = '1800px';
      document.getElementById('linguaplay-yt-drawer').appendChild(filler);
      document.getElementById('lp-ai-btn').focus({preventScroll:true});
      document.getElementById('linguaplay-yt-drawer').scrollTop = 0;
    })()`);
    try {
      await click('lp-ai-btn');
      assert.equal(await evaluate('document.getElementById("lp-ai-loading").style.display'), 'block');
      await evaluate('document.getElementById("linguaplay-yt-drawer").scrollTop = 90');
      assert.equal(await evaluate('document.getElementById("linguaplay-yt-drawer").scrollTop'), 90);
      await waitFor('document.getElementById("lp-ai-loading").style.display === "none"', 100);
      assert.equal(await evaluate('document.getElementById("linguaplay-yt-drawer").scrollTop'), 90, 'A delayed explanation must not override a new reading position');
      assert.equal(await evaluate('document.activeElement.id'), 'lp-ai-btn', 'Scrolling while waiting must not move focus to the completed explanation');
    } finally {
      await evaluate('document.getElementById("analysis-scroll-content").remove()');
    }

    await evaluate('document.getElementById("lp-ai-btn").focus()');
    await click('lp-ai-btn');
    assert.equal(await evaluate('document.getElementById("lp-ai-loading").style.display'), 'block');
    await evaluate('document.getElementById("lp-chat-input").focus({preventScroll:true})');
    await rpc('Input.insertText', {text: 'Why is this '}, sessionId);
    await waitFor('document.getElementById("lp-ai-loading").style.display === "none"', 100);
    assert.equal(await evaluate('document.activeElement.id'), 'lp-chat-input', 'A delayed explanation must preserve focus while a follow-up is being typed');
    await rpc('Input.insertText', {text: 'form?'}, sessionId);
    assert.equal(await evaluate('document.getElementById("lp-chat-input").value'), 'Why is this form?', 'Typing continues in the original draft after the explanation arrives');
    await evaluate('document.getElementById("lp-chat-input").value = ""');
  }
  const senseiChat = await checkSenseiChat({ evaluate });
  await checkStudyScrolling(false);
  assert.equal(await evaluate('document.getElementById("linguaplay-yt-drawer").parentElement.id'), 'secondary', 'The drawer must use the outer sidebar, above the expanded Mix');
  assert.equal(await evaluate('document.getElementById("linguaplay-yt-drawer").getBoundingClientRect().bottom <= document.getElementById("mix-card").getBoundingClientRect().top'), true);
  const drawerTop = await evaluate('document.getElementById("linguaplay-yt-drawer").getBoundingClientRect().top');
  await evaluate('document.getElementById("mix-details").open = false');
  assert.equal(await evaluate('document.getElementById("linguaplay-yt-drawer").getBoundingClientRect().top'), drawerTop, 'Collapsing Mix must not move the translation card');
  await evaluate('document.getElementById("mix-details").open = true; const sidebar = document.getElementById("secondary"); sidebar.insertBefore(document.getElementById("mix-card"), sidebar.firstChild)');
  await waitFor('document.getElementById("secondary").firstElementChild.id === "linguaplay-yt-drawer"');
  assert.equal(await evaluate('document.getElementById("linguaplay-yt-drawer").getBoundingClientRect().bottom <= document.getElementById("mix-card").getBoundingClientRect().top'), true);
  if (process.env.VISIBILITY_SCREENSHOT_PATH) {
    const screenshot = await rpc('Page.captureScreenshot', { format: 'png' }, sessionId);
    await writeFile(process.env.VISIBILITY_SCREENSHOT_PATH, Buffer.from(screenshot.data, 'base64'));
  }
  await click('linguaplay-visibility-toggle');
  current = await state();
  assert.equal(current.pressed, 'true');
  assert.equal(current.label, 'Show Japanese subtitles and translation');
  assert.equal(current.title, current.label);
  assert.equal(current.overlay, 'none');
  assert.equal(current.drawer, 'none');
  assert.equal(current.nativeOpacity, '1', 'Hiding Japanese subtitles must reveal original captions when YouTube CC is on');
  assert.equal(current.fallbackOpacity, '1');
  assert.equal(current.eye, 'none');
  assert.notEqual(current.eyeOff, 'none');
  assert.deepEqual(current.playerEvents, []);

  // YouTube's own CC button can disable and restore original captions while
  // the extension's Japanese overlay stays hidden.
  assert.equal(await evaluate('document.querySelector(".ytp-subtitles-button").getAttribute("aria-pressed")'), 'true');
  await evaluate('document.querySelector(".ytp-subtitles-button").click()');
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".ytp-caption-window-container")).display'), 'none');
  assert.equal((await state()).overlay, 'none');
  await evaluate('document.querySelector(".ytp-subtitles-button").click(); window.playerEvents = []');
  assert.notEqual(await evaluate('getComputedStyle(document.querySelector(".ytp-caption-window-container")).display'), 'none');
  assert.equal((await state()).nativeOpacity, '1');
  assert.equal((await state()).overlay, 'none');

  // A sidebar rebuild must retain the same drawer and in-flight translation.
  await evaluate(`window.savedDrawer = document.getElementById('linguaplay-yt-drawer');
    const previousSidebar = document.getElementById('secondary');
    const replacementSidebar = previousSidebar.cloneNode(true);
    replacementSidebar.querySelector('#linguaplay-yt-drawer').remove();
    previousSidebar.replaceWith(replacementSidebar);
    window.dispatchEvent(new Event('resize'));`);
  assert.equal(await evaluate('document.getElementById("secondary").firstElementChild === window.savedDrawer'), true);
  assert.equal(await evaluate('document.querySelectorAll("#linguaplay-yt-drawer").length'), 1);
  assert.equal((await state()).drawer, 'none');
  await evaluate('document.getElementById("secondary").style.display = "none"; window.dispatchEvent(new Event("resize"))');
  assert.equal(await evaluate('window.savedDrawer.parentElement === document.body && window.savedDrawer.classList.contains("floating-fallback")'), true);
  await evaluate('document.getElementById("secondary").style.display = "flex"; window.dispatchEvent(new Event("resize"))');
  assert.equal(await evaluate('document.getElementById("secondary").firstElementChild === window.savedDrawer && !window.savedDrawer.classList.contains("floating-fallback")'), true);

  await evaluate('document.querySelector(".ytp-caption-segment").textContent = "犬がいる"; window.completeTranslation()');
  await waitFor('document.getElementById("linguaplay-yt-tokens").textContent.includes("犬") && document.getElementById("lp-sentence-en").textContent === "A cat is here"');
  current = await state();
  assert.equal(current.overlay, 'none');
  assert.equal(current.drawer, 'none');
  await click('linguaplay-toggle-trigger');
  current = await state();
  assert.equal(current.toolbar, 'flex');
  assert.equal(current.button, 'flex');
  assert.equal(current.pressed, 'true');
  assert.equal(current.settings, 'flex');
  assert.equal(current.expanded, 'true');
  assert.equal(current.panelAboveBar, true);
  assert.equal(current.panelInside, true);
  const checkCompactToolbar = async () => {
    const compact = await evaluate(`(() => {
      const bar = document.getElementById('linguaplay-yt-bar');
      const {width, height} = bar.getBoundingClientRect();
      const controls = Array.from(bar.children)
        .filter(control => getComputedStyle(control).display !== 'none')
        .map(control => control.id);
      return {width, height, controls};
    })()`);
    assert.ok(compact.width <= 360 && compact.height <= 48, JSON.stringify(compact));
    assert.deepEqual(compact.controls, [
      'linguaplay-bar-logo', 'linguaplay-reading-mode', 'linguaplay-jimaku-btn',
      'linguaplay-voice-btn', 'linguaplay-more-menu', 'linguaplay-collapse-btn',
    ]);
  };
  await checkCompactToolbar();
  await evaluate('document.getElementById("linguaplay-reading-mode").value="romaji";document.getElementById("linguaplay-reading-mode").dispatchEvent(new Event("change"))');
  assert.match(await evaluate('document.querySelector(".linguaplay-token-reading").textContent'),/^[a-z]/i);
  await evaluate('document.getElementById("linguaplay-reading-mode").value="hidden";document.getElementById("linguaplay-reading-mode").dispatchEvent(new Event("change"))');
  assert.equal(await evaluate('getComputedStyle(document.querySelector(".linguaplay-token-reading")).display'),'none');
  await evaluate('document.getElementById("linguaplay-reading-mode").value="furigana";document.getElementById("linguaplay-reading-mode").dispatchEvent(new Event("change"))');
  await pressKey('Enter','Enter',13,'linguaplay-more-trigger');
  assert.equal(await evaluate('document.getElementById("linguaplay-more-menu").open'),true);
  assert.equal(await evaluate('document.getElementById("linguaplay-upload-sub-btn").offsetParent!==null'),true);
  assert.equal(await evaluate('document.getElementById("linguaplay-fetch-lyrics-btn").offsetParent!==null'),true);
  if (process.env.VISIBILITY_PANEL_SCREENSHOT_PATH) {
    const screenshot = await rpc('Page.captureScreenshot', {format:'png'},sessionId);
    await writeFile(process.env.VISIBILITY_PANEL_SCREENSHOT_PATH.replace(/\.png$/, '-more.png'),Buffer.from(screenshot.data,'base64'));
  }
  // Keep all actions reachable when the player is shorter than the open menu.
  assert.equal(await evaluate(`(() => {
    const player = document.getElementById('movie_player');
    const menu = document.querySelector('.linguaplay-more-actions');
    const last = document.getElementById('linguaplay-open-settings-btn');
    player.style.height = '220px';
    window.dispatchEvent(new Event('resize'));
    const bounds = menu.getBoundingClientRect();
    last.focus();
    const item = last.getBoundingClientRect();
    const fits = bounds.top >= player.getBoundingClientRect().top &&
      bounds.bottom <= document.getElementById('linguaplay-yt-bar').getBoundingClientRect().top &&
      item.top >= bounds.top && item.bottom <= bounds.bottom;
    player.style.height = '';
    window.dispatchEvent(new Event('resize'));
    return fits;
  })()`), true, 'Extension settings can receive focus inside a short player');
  await pressKey('Escape','Escape',27,'linguaplay-more-trigger');
  assert.equal(await evaluate('document.getElementById("linguaplay-more-menu").open'),false);
  assert.equal((await state()).toolbar,'flex','Escape closes More before the toolbar');
  if (process.env.VISIBILITY_PANEL_SCREENSHOT_PATH) {
    const screenshot = await rpc('Page.captureScreenshot', { format: 'png' }, sessionId);
    await writeFile(process.env.VISIBILITY_PANEL_SCREENSHOT_PATH, Buffer.from(screenshot.data, 'base64'));
  }
  await evaluate('document.getElementById("movie_player").style.width = "420px"; window.dispatchEvent(new Event("resize"))');
  current = await state();
  assert.equal(current.panelInside, true);
  assert.equal(current.panelOverflow, false);
  assert.equal(current.panelAboveBar, true);
  await checkCompactToolbar();
  if (process.env.VISIBILITY_PANEL_SCREENSHOT_PATH) {
    const screenshot = await rpc('Page.captureScreenshot', {format:'png'},sessionId);
    await writeFile(process.env.VISIBILITY_PANEL_SCREENSHOT_PATH.replace(/\.png$/, '-narrow.png'),Buffer.from(screenshot.data,'base64'));
  }
  await evaluate('document.getElementById("movie_player").style.width = "900px"; window.dispatchEvent(new Event("resize"))');

  // Trusted input exercises the native button's Enter and Space activation.
  async function pressKey(key, code, virtualKey, target = 'linguaplay-visibility-toggle') {
    await evaluate(`document.getElementById(${JSON.stringify(target)}).focus()`);
    for (const type of ['keyDown', 'keyUp']) {
      await rpc('Input.dispatchKeyEvent', {
        type, key, code, windowsVirtualKeyCode: virtualKey,
        ...(type === 'keyDown' && key !== 'Escape' ? { text: key === 'Enter' ? '\r' : ' ' } : {}),
      }, sessionId);
    }
  }
  await pressKey('Enter', 'Enter', 13);
  current = await state();
  assert.equal(current.pressed, 'false');
  assert.equal(current.overlay, 'flex');
  assert.notEqual(current.drawer, 'none');
  assert.ok(current.tokens.includes('犬'));
  assert.equal(current.translation, 'A cat is here');
  assert.deepEqual(current.playerEvents, []);
  await pressKey(' ', 'Space', 32);
  assert.equal((await state()).pressed, 'true');
  assert.deepEqual((await state()).playerEvents, []);
  await pressKey('Escape', 'Escape', 27, 'linguaplay-reading-mode');
  current = await state();
  assert.equal(current.expanded, 'false');
  assert.equal(current.toolbar, 'none');
  assert.equal(await evaluate('document.activeElement.id'), 'linguaplay-toggle-trigger');
  await pressKey('Enter', 'Enter', 13, 'linguaplay-toggle-trigger');
  assert.equal((await state()).toolbar, 'flex');
  await evaluate('document.body.click()');
  assert.equal((await state()).toolbar, 'none');
  await evaluate('document.activeElement.blur(); document.getElementById("movie_player").classList.add("ytp-autohide")');
  assert.equal((await state()).nativeBarOpacity, '0');
  await pressKey('Enter', 'Enter', 13, 'linguaplay-toggle-trigger');
  assert.equal((await state()).nativeBarOpacity, '1', 'Focused keyboard controls must be visible');
  await click('linguaplay-collapse-btn');
  await evaluate('document.getElementById("movie_player").classList.remove("ytp-autohide"); window.playerEvents = []');

  // YouTube may replace the bar without changing the video or caption state.
  await evaluate('document.querySelector(".ytp-chrome-bottom").remove(); window.mountControls(false); window.dispatchEvent(new Event("resize"))');
  assert.equal(await evaluate('document.querySelector(".ytp-right-controls").firstElementChild === window.savedGroup'), true);
  assert.equal((await state()).pressed, 'true');
  await evaluate('document.querySelector(".ytp-chrome-bottom").remove(); window.dispatchEvent(new Event("resize"))');
  assert.equal(await evaluate('document.getElementById("linguaplay-yt-controls")'), null);
  await evaluate('window.mountControls(); window.dispatchEvent(new Event("resize")); window.visibilityTestApi.injectUI(); window.visibilityTestApi.injectUI()');
  assert.equal(await evaluate('document.querySelectorAll("#linguaplay-yt-controls").length'), 1);
  assert.equal(await evaluate('document.getElementById("linguaplay-yt-controls") === window.savedGroup'), true);
  assert.equal((await state()).pressed, 'true');

  // Original captions remain visible while the Japanese overlay is hidden,
  // including after switching to an English caption.
  await evaluate('document.querySelector(".ytp-caption-segment").textContent = "English caption"');
  await waitFor('!document.getElementById("linguaplay-yt-tokens-overlay").classList.contains("active")');
  assert.equal((await state()).nativeOpacity, '1');
  await click('linguaplay-visibility-toggle');
  assert.equal((await state()).nativeOpacity, '1');
  await click('lp-dismiss-btn');
  await click('linguaplay-visibility-toggle');
  await click('linguaplay-visibility-toggle');
  assert.equal((await state()).drawer, 'none');

  await click('linguaplay-visibility-toggle');
  await evaluate('history.pushState({}, "", "?v=next-video"); window.visibilityTestApi.checkAndInitVideo()');
  await evaluate('document.querySelector(".ytp-chrome-bottom").remove(); window.mountControls(); window.visibilityTestApi.checkAndInitVideo()');
  assert.equal(await evaluate('document.getElementById("linguaplay-yt-controls").nextElementSibling.classList.contains("ytp-subtitles-button")'), true);
  assert.equal(await evaluate('document.querySelectorAll("#linguaplay-toggle-trigger").length'), 1);
  await evaluate('window.visibilityTestApi.setTimeline([{ start:0, end:2, text:"犬がいる" }])');
  current = await state();
  assert.equal(current.pressed, 'true');
  assert.equal(current.nativeOpacity, '1', 'An active Japanese timeline must not hide original captions when the overlay is hidden');
  await click('linguaplay-toggle-trigger');
  current = await state();
  assert.equal(current.toolbar, 'flex');
  assert.equal(current.panelInside, true);
  assert.equal(current.panelAboveBar, true);
  await click('linguaplay-collapse-btn');
  assert.ok(current.tokens.includes('犬'));
  assert.equal(current.overlay, 'none');
  const fullscreen = await rpc('Runtime.evaluate', {
    expression: 'document.getElementById("movie_player").requestFullscreen().then(() => !!document.fullscreenElement)',
    userGesture: true, awaitPromise: true, returnByValue: true,
  }, sessionId);
  assert.equal(fullscreen.result.value, true, JSON.stringify(fullscreen));
  await click('linguaplay-collapse-btn');
  current = await state();
  assert.equal(current.button, 'flex');
  assert.equal(current.insidePlayer, true);
  assert.equal(current.pressed, 'true');
  await click('linguaplay-toggle-trigger');
  current = await state();
  assert.equal(current.toolbar, 'flex');
  assert.equal(current.panelInside, true);
  assert.equal(current.panelAboveBar, true);
  await click('linguaplay-collapse-btn');
  await click('linguaplay-visibility-toggle');
  assert.equal((await state()).overlay, 'flex');
  assert.equal((await state()).nativeOpacity, '0');
  await evaluate('document.querySelector(".linguaplay-yt-token").click()');
  await checkStudyScrolling(true);
  await click('lp-dismiss-btn');
  await evaluate('document.exitFullscreen()');

  // The PR's logo toggle must work with the current native controls and
  // preserve the separate Japanese-overlay visibility setting.
  await click('linguaplay-bar-logo');
  current = await state();
  assert.equal(current.overlay, 'none');
  assert.equal(current.drawer, 'none');
  assert.equal(current.toolbar, 'none');
  assert.equal(current.expanded, 'false');
  assert.equal(current.nativeOpacity, '1');
  assert.equal(await evaluate('document.getElementById("linguaplay-toggle-trigger").classList.contains("app-disabled")'), true);
  assert.equal(await evaluate('chrome.storage.local.get("linguaplay_app_enabled").then(settings => settings.linguaplay_app_enabled)'), false);
  await click('linguaplay-toggle-trigger');
  current = await state();
  assert.equal(current.overlay, 'flex');
  assert.equal(current.nativeOpacity, '0');
  assert.equal(current.expanded, 'true');
  await click('linguaplay-visibility-toggle');
  await click('linguaplay-bar-logo');
  assert.equal((await state()).nativeOpacity, '1');
  await click('linguaplay-toggle-trigger');
  current = await state();
  assert.equal(current.pressed, 'true');
  assert.equal(current.overlay, 'none');
  assert.equal(current.nativeOpacity, '1');
  assert.equal(await evaluate('chrome.storage.local.get("linguaplay_app_enabled").then(settings => settings.linguaplay_app_enabled)'), true);

  // Recreate all page DOM and rerun the bundle as on a full refresh.
  await rpc('Page.reload', {}, sessionId);
  await waitFor('document.readyState === "complete" && !document.getElementById("linguaplay-yt-widget")');
  assert.equal(await evaluate('document.documentElement.classList.contains("linguaplay-subtitles-hidden")'), false);
  return { liveCaptions: true, asyncTranslation: true, slowRouterAnalysis: !!routerUrl, senseiChat, toolbar: true, keyboard: true, fullscreen: true, navigation: true, refresh: true, nativePlacement: true, autoHide: true, narrowLayout: true, replacement: true, aboveExpandedMix: true, sidebarReplacement: true, sidebarFallback: true, logoToggle: true };
}
