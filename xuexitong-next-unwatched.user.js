// ==UserScript==
// @name         学习通：自动切课与课件批量保存
// @namespace    local.xuexitong.next-unwatched
// @version      0.6.0
// @description  视频结束后查找下一个未完成视频，并扫描保存课程章节中的附件课件。
// @match        *://*/mycourse/studentstudy*
// @match        *://*.chaoxing.com/*
// @match        *://*.gdhkmooc.com/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(() => {
  'use strict';

  const MESSAGE = 'xuexitong-video-ended-v1';
  const allowedHost = host => host === location.hostname ||
    host === 'gdhkmooc.com' || host.endsWith('.gdhkmooc.com') ||
    host === 'chaoxing.com' || host.endsWith('.chaoxing.com');

  // 播放器通常在 iframe 内。只传递“自然播完”事件，不读写学习记录。
  const seenVideos = new WeakSet();
  function tryPlayHere() {
    const video = [...document.querySelectorAll('video')].find(v => !v.ended && v.paused);
    video?.play().catch(() => window.top.postMessage({ type: MESSAGE, action: 'blocked' }, '*'));
    document.querySelectorAll('iframe').forEach(frame => {
      frame.contentWindow?.postMessage({ type: MESSAGE, action: 'play' }, '*');
    });
  }
  function bindVideos() {
    document.querySelectorAll('video').forEach(video => {
      if (seenVideos.has(video)) return;
      seenVideos.add(video);
      const announce = () => window.top.postMessage({ type: MESSAGE, action: 'ready' }, '*');
      if (video.readyState >= 1) announce();
      else video.addEventListener('loadedmetadata', announce, { once: true });
      video.addEventListener('ended', () => {
        if (!video.duration || video.currentTime < video.duration - 1) return;
        window.top.postMessage({ type: MESSAGE, action: 'ended' }, '*');
      });
    });
  }
  bindVideos();
  new MutationObserver(bindVideos).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener('message', event => {
    if (event.data?.type !== MESSAGE || event.data.action !== 'play') return;
    if (event.source !== window.top) return;
    tryPlayHere();
  });

  if (window !== window.top || !location.pathname.startsWith('/mycourse/studentstudy') ||
      !document.querySelector('#coursetree, #mainid')) return;

  let enabled = sessionStorage.getItem('xuexitong-next-enabled') !== '0';
  let moving = false;
  let coursewareScanRunning = false;
  let lastEndedAt = 0;
  const panel = document.createElement('button');
  Object.assign(panel.style, {
    position: 'fixed', right: '16px', bottom: '16px', zIndex: '2147483647',
    padding: '9px 12px', border: '1px solid #999', borderRadius: '8px',
    background: '#fff', color: '#222', cursor: 'pointer', boxShadow: '0 2px 8px #0003'
  });
  function status(message) {
    panel.textContent = `自动切下一未完成章节：${enabled ? '开' : '关'}${message ? ` · ${message}` : ''}`;
  }
  panel.addEventListener('click', () => {
    if (coursewareScanRunning) {
      status('课件扫描中，暂时不能切换自动播放');
      return;
    }
    enabled = !enabled;
    sessionStorage.setItem('xuexitong-next-enabled', enabled ? '1' : '0');
    window.videoAutoPlay = enabled ? 1 : 0;
    status(enabled ? '尝试播放当前视频' : '已停止');
    if (enabled) tryPlayHere();
  });
  status('点击切换');
  document.body.appendChild(panel);
  window.videoAutoPlay = enabled ? 1 : 0;
  if (enabled) setTimeout(tryPlayHere, 1500);

  // 这套页面的播放器嵌在 #iframe 内的第二层 iframe，页面源码也直接访问其内容。
  // 从顶层补充监听，避免播放器 iframe 没有执行用户脚本时漏掉 ended 事件。
  const topBoundVideos = new WeakSet();
  const observedDocs = new WeakSet();
  function scanFrames(doc = document) {
    doc.querySelectorAll('video').forEach(video => {
      if (topBoundVideos.has(video)) return;
      topBoundVideos.add(video);
      video.addEventListener('ended', () => scheduleMove(video));
    });
    if (!observedDocs.has(doc)) {
      observedDocs.add(doc);
      new MutationObserver(() => scanFrames(doc)).observe(doc.documentElement, { childList: true, subtree: true });
    }
    doc.querySelectorAll('iframe').forEach(frame => {
      if (!frame.dataset.xuexitongScanBound) {
        frame.dataset.xuexitongScanBound = '1';
        frame.addEventListener('load', () => {
          try { if (frame.contentDocument?.documentElement) scanFrames(frame.contentDocument); } catch {}
        });
      }
      try {
        if (frame.contentDocument?.documentElement) scanFrames(frame.contentDocument);
      } catch { /* 跨域播放器交给 iframe 内的消息监听器。 */ }
    });
  }
  scanFrames();

  function currentCardVideos(doc = null, found = []) {
    if (!doc) {
      try { doc = document.querySelector('#iframe')?.contentDocument; } catch { return found; }
    }
    if (!doc) return found;
    found.push(...doc.querySelectorAll('video, #video_html5_api'));
    doc.querySelectorAll('iframe').forEach(frame => {
      try { if (frame.contentDocument?.documentElement) currentCardVideos(frame.contentDocument, found); } catch {}
    });
    return found;
  }

  function cardHasVideo() {
    try {
      const doc = document.querySelector('#iframe')?.contentDocument;
      return !!doc?.querySelector('video, #video_html5_api, iframe.ans-insertvideo-online');
    } catch { return false; }
  }

  function playCurrentCardVideo() {
    try { window.playFirstVideo?.(); } catch {}
    const video = currentCardVideos().find(item => !item.ended && item.paused);
    video?.play().catch(() => status('浏览器拦截播放；请前台点一次播放'));
  }

  function currentChapterId() {
    return document.querySelector('#chapterIdid')?.value ||
      document.querySelector('#coursetree .posCatalog_active[id^="cur"]')?.id.slice(3) ||
      new URLSearchParams(location.search).get('chapterId');
  }

  function activeCardId() {
    return document.querySelector('#prev_tab .prev_ul li.active')?.getAttribute('cardid') || '';
  }

  function chapterRows() {
    return [...document.querySelectorAll('#coursetree .posCatalog_select[id^="cur"]')];
  }

  function currentIndex(rows) {
    const chapterId = currentChapterId();
    return rows.findIndex(row => row.id === `cur${chapterId}` ||
      row.classList.contains('posCatalog_active'));
  }

  function isUnfinished(row) {
    // 这套页面用橙色任务点数字标记未完成；绿色对勾表示完成。
    return !!row.querySelector('.orange01, .orangeNew, .catalog_points_yi');
  }

  function waitForChapterVideo(chapterId, timeout = 9000) {
    return new Promise(resolve => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (!enabled) {
          clearInterval(timer);
          resolve(false);
          return;
        }
        if (currentChapterId() === chapterId && cardHasVideo()) {
          clearInterval(timer);
          resolve(true);
          return;
        }
        if (Date.now() - started >= timeout) {
          clearInterval(timer);
          resolve(false);
        }
      }, 500);
    });
  }

  function waitForCardVideo(chapterId, cardId, timeout = 9000) {
    return new Promise(resolve => {
      const started = Date.now();
      const timer = setInterval(() => {
        if (!enabled) {
          clearInterval(timer);
          resolve(false);
          return;
        }
        if (currentChapterId() === chapterId && activeCardId() === cardId && cardHasVideo()) {
          clearInterval(timer);
          resolve(true);
          return;
        }
        if (Date.now() - started >= timeout) {
          clearInterval(timer);
          resolve(false);
        }
      }, 500);
    });
  }

  async function advanceWithinChapter() {
    const tabs = [...document.querySelectorAll('#prev_tab .prev_ul li[cardid]')];
    const currentCard = activeCardId();
    const index = tabs.findIndex(tab => tab.getAttribute('cardid') === currentCard);
    if (index < 0 || index >= tabs.length - 1 || typeof window.changeDisplayContent !== 'function') return false;
    const chapterId = currentChapterId();
    const courseId = document.querySelector('#curCourseId')?.value;
    const clazzId = document.querySelector('#curClazzId')?.value;
    const attemptedCards = new Set();
    for (let i = index + 1; i < tabs.length && enabled; i++) {
      const cardId = tabs[i].getAttribute('cardid');
      if (!cardId || attemptedCards.has(cardId)) continue;
      attemptedCards.add(cardId);
      status('检查本章后续内容');
      try {
        window.changeDisplayContent(i + 1, tabs.length, chapterId, courseId, clazzId, '');
      } catch { continue; }
      const foundVideo = await waitForCardVideo(chapterId, cardId);
      if (foundVideo) {
        status('本章找到后续视频');
        playCurrentCardVideo();
        return true;
      }
    }
    return false;
  }

  async function advanceToNextVideo() {
    if (!enabled || moving) return;
    moving = true;
    const attempted = new Set();
    let attempts = 0;
    while (enabled && attempts++ < 50) {
      if (await advanceWithinChapter()) {
        moving = false;
        return;
      }
      const rows = chapterRows();
      const index = currentIndex(rows);
      if (index < 0) { status('没识别到当前章节'); break; }
      const next = rows.slice(index + 1).find(row => isUnfinished(row) && !attempted.has(row.id));
      if (!next) { status('后面没有未完成的视频任务'); break; }
      attempted.add(next.id);
      const nextId = next.id.slice(3);
      const title = next.querySelector('.posCatalog_name')?.textContent.trim() || next.textContent.trim();
      status(`检查下一项：${title.slice(0, 22)}`);
      try {
        const courseId = document.querySelector('#curCourseId')?.value;
        const clazzId = document.querySelector('#curClazzId')?.value;
        const cpi = document.querySelector('#curCpi')?.value;
        if (typeof window.getTeacherAjax === 'function' && courseId && clazzId && cpi) {
          window.getTeacherAjax(courseId, clazzId, nextId, cpi, '', '', 'false');
        } else {
          (next.querySelector('.posCatalog_name') || next).click();
        }
      } catch {
        (next.querySelector('.posCatalog_name') || next).click();
      }
      await new Promise(resolve => setTimeout(resolve, 700));
      const foundVideo = await waitForChapterVideo(nextId);
      if (foundVideo) {
        moving = false;
        status(`找到视频：${title.slice(0, 22)}`);
        playCurrentCardVideo();
        return;
      }
      // PPT、文档等没有视频的任务点不做完成标记，继续查找后面的未完成视频。
      if (currentChapterId() !== nextId) {
        status('章节加载未确认，继续检查');
      } else {
        status(`跳过无视频项：${title.slice(0, 20)}`);
      }
    }
    moving = false;
    if (enabled && attempts >= 50) status('连续查找次数已达上限');
  }

  function scheduleMove(video = null) {
    if (!enabled || Date.now() - lastEndedAt < 5000) return;
    lastEndedAt = Date.now();
    const chapterId = currentChapterId();
    const cardId = activeCardId();
    status(document.hidden ? '后台等待视频结束处理' : '视频结束，等待页面切换');
    setTimeout(async () => {
      if (!enabled) return;
      const chapterChanged = currentChapterId() !== chapterId;
      const cardChanged = activeCardId() !== cardId;
      if ((chapterChanged || cardChanged) && cardHasVideo()) {
        status('页面已切换到视频');
        playCurrentCardVideo();
        return;
      }
      const pending = currentCardVideos().find(v => !v.ended && v !== video);
      if (pending) {
        status('当前卡片还有视频，继续播放');
        if (pending.paused) pending.play().catch(() => status('浏览器拦截播放；请前台点一次播放'));
        return;
      }
      if (video && (!video.ended || !video.isConnected) && !chapterChanged && !cardChanged) return;
      await advanceToNextVideo();
    }, 5000);
  }

  window.addEventListener('message', event => {
    if (!enabled || event.data?.type !== MESSAGE) return;
    try {
      if (!allowedHost(new URL(event.origin).hostname)) return;
    } catch { return; }
    if (event.data.action === 'ready') {
      status('已识别播放器，尝试播放');
      event.source?.postMessage({ type: MESSAGE, action: 'play' }, event.origin);
      return;
    }
    if (event.data.action === 'blocked') {
      status('浏览器拦截了自动播放，请点一次播放');
      return;
    }
    if (event.data.action === 'ended') scheduleMove();
  });

  // 课件保存只读取登录后页面可见的附件信息，并通过学习通的文件状态接口取文件。
  // 扫描全课时顺序切换章节卡片，结束后恢复原位置；不播放视频、不答题、不点击完成。
  function initCoursewareSaver() {
    const saveButton = document.createElement('button');
    saveButton.type = 'button';
    saveButton.textContent = '课件保存';
    Object.assign(saveButton.style, {
      position: 'fixed', right: '16px', bottom: '62px', zIndex: '2147483647',
      padding: '9px 12px', border: '1px solid #6887a6', borderRadius: '8px',
      background: '#fff', color: '#24384c', cursor: 'pointer',
      boxShadow: '0 2px 8px #0003'
    });

    const box = document.createElement('section');
    Object.assign(box.style, {
      position: 'fixed', right: '16px', bottom: '108px', zIndex: '2147483647',
      width: 'min(440px, calc(100vw - 32px))', maxHeight: '70vh', overflow: 'hidden',
      display: 'none', background: '#fff', color: '#202733', border: '1px solid #c8d1dc',
      borderRadius: '12px', boxShadow: '0 8px 28px #0004',
      font: '14px/1.5 system-ui, sans-serif'
    });
    box.innerHTML = [
      '<header style="display:flex;align-items:center;justify-content:space-between;padding:12px 14px;border-bottom:1px solid #e5e9ef">',
      '<strong>课程课件保存</strong>',
      '<button type="button" data-role="close" aria-label="关闭" style="border:0;background:transparent;font-size:20px;cursor:pointer">×</button>',
      '</header>',
      '<div style="padding:12px 14px">',
      '<div style="color:#5d6877;margin-bottom:10px">扫描会依次切换章节卡片，结束后尝试恢复原位置。不会播放视频、答题或点击完成；页面访问记录仍按学习通自身规则处理。</div>',
      '<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:10px">',
      '<button type="button" data-role="scan">扫描整门课</button>',
      '<button type="button" data-role="stop" disabled>停止扫描</button>',
      '<button type="button" data-role="select">取消全选</button>',
      '<button type="button" data-role="download" disabled>下载已选课件</button>',
      '</div>',
      '<div data-role="status" aria-live="polite" style="min-height:22px;color:#425466;margin-bottom:8px">尚未扫描</div>',
      '<div data-role="items" style="max-height:38vh;overflow:auto;border-top:1px solid #e5e9ef"></div>',
      '</div>'
    ].join('');
    const style = document.createElement('style');
    style.textContent = [
      '[data-xuexitong-courseware] button{padding:6px 9px;border:1px solid #c7d0da;border-radius:6px;background:#f8fafc;color:#263746;cursor:pointer}',
      '[data-xuexitong-courseware] button:disabled{opacity:.5;cursor:default}',
      '[data-xuexitong-courseware] [data-role="items"] label{display:flex;gap:8px;align-items:flex-start;padding:7px 3px;border-bottom:1px solid #edf0f4;cursor:pointer}',
      '[data-xuexitong-courseware] [data-role="items"] label span{overflow-wrap:anywhere}',
    ].join('');
    box.dataset.xuexitongCourseware = '1';
    box.prepend(style);
    document.body.append(saveButton, box);

    const statusEl = box.querySelector('[data-role="status"]');
    const itemsEl = box.querySelector('[data-role="items"]');
    const scanButton = box.querySelector('[data-role="scan"]');
    const stopButton = box.querySelector('[data-role="stop"]');
    const selectButton = box.querySelector('[data-role="select"]');
    const downloadButton = box.querySelector('[data-role="download"]');
    let foundItems = [];
    let stopRequested = false;

    const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
    function setStatus(message) { statusEl.textContent = message; }
    function cleanName(value) {
      return String(value || '课件').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 150) || '课件';
    }
    function normalizeAttachments(raw, chapter, card) {
      const output = [];
      if (!Array.isArray(raw)) return output;
      for (const item of raw) {
        const data = item && item.property ? item.property : item;
        if (!data) continue;
        const objectid = data.objectid || data.objectId || data.object_id;
        if (!objectid) continue;
        const name = data.name || data.filename || data.fileName || data.title || '课件';
        if (/\.(mp4|m4v|mov|m3u8|ts|mp3|m4a|wav|flv|avi)$/i.test(name)) continue;
        output.push({
          objectid: String(objectid),
          name: String(name),
          chapter: String(chapter || '未命名章节'),
          card: String(card || ''),
          size: Number(data.size) || 0
        });
      }
      return output;
    }
    function readAttachmentState() {
      let root;
      try { root = document.querySelector('#iframe')?.contentWindow; } catch {}
      if (!root) return { ready: false, files: [] };
      let readyArray = false;
      let pendingAttachmentFrame = false;
      const files = [];
      const visited = new WeakSet();
      function walk(win, depth) {
        if (!win || depth > 5 || visited.has(win)) return;
        visited.add(win);
        try {
          const doc = win.document;
          const frame = win.frameElement;
          if (frame?.matches('iframe.ans-attach-online, iframe[src*="ans-attach"], iframe[src*="ananas"]')) {
            if (Array.isArray(win.attachments)) readyArray = true;
            else pendingAttachmentFrame = true;
          }
          if (Array.isArray(win.attachments)) {
            readyArray = true;
            files.push(...normalizeAttachments(win.attachments));
          }
          doc.querySelectorAll('iframe').forEach(child => {
            try {
              const childWindow = child.contentWindow;
              if (child.matches('iframe.ans-attach-online, iframe[src*="ans-attach"], iframe[src*="ananas"]') &&
                  !Array.isArray(childWindow?.attachments)) pendingAttachmentFrame = true;
              walk(childWindow, depth + 1);
            } catch {}
          });
        } catch {}
      }
      walk(root, 0);
      let mainReady = false;
      try { mainReady = root.document.readyState === 'complete'; } catch {}
      return { ready: readyArray || (mainReady && !pendingAttachmentFrame), files };
    }
    function mergeItems(items) {
      const byId = new Map(foundItems.map(item => [item.objectid, item]));
      for (const item of items) if (!byId.has(item.objectid)) byId.set(item.objectid, item);
      foundItems = [...byId.values()];
      renderItems();
    }
    function renderItems() {
      itemsEl.replaceChildren();
      if (!foundItems.length) {
        itemsEl.textContent = '还没有找到可下载的附件课件。';
        downloadButton.disabled = true;
        selectButton.disabled = true;
        return;
      }
      selectButton.disabled = false;
      downloadButton.disabled = false;
      foundItems.forEach((item, index) => {
        const label = document.createElement('label');
        const check = document.createElement('input');
        check.type = 'checkbox';
        check.checked = true;
        check.dataset.index = String(index);
        const text = document.createElement('span');
        text.textContent = [item.chapter, item.card, item.name].filter(Boolean).join(' · ');
        label.append(check, text);
        itemsEl.append(label);
      });
    }
    async function waitUntil(predicate, timeout = 12000) {
      const started = Date.now();
      while (!stopRequested && Date.now() - started < timeout) {
        try { if (predicate()) return true; } catch {}
        await wait(250);
      }
      return false;
    }
    function cardFrameIsLoaded(chapterId, cardIndex) {
      const frame = document.querySelector('#iframe');
      if (!frame) return false;
      try {
        const frameUrl = new URL(frame.getAttribute('src') || frame.src, location.href);
        if (frameUrl.searchParams.get('knowledgeid') !== String(chapterId)) return false;
        const cardNum = frameUrl.searchParams.get('num');
        if (cardNum !== null && cardNum !== String(cardIndex)) return false;
        return frame.contentDocument?.readyState === 'complete' &&
          frame.contentWindow.location.href === frameUrl.href;
      } catch { return false; }
    }
    async function waitForCardFiles(chapterId, cardIndex) {
      const frameReady = await waitUntil(() => cardFrameIsLoaded(chapterId, cardIndex), 16000);
      if (!frameReady) return [];
      const started = Date.now();
      let noAttachmentSince = 0;
      while (!stopRequested && Date.now() - started < 7000) {
        const state = readAttachmentState();
        if (state.ready) return state.files;
        if (!noAttachmentSince && cardFrameIsLoaded(chapterId, cardIndex)) noAttachmentSince = Date.now();
        if (noAttachmentSince && Date.now() - noAttachmentSince > 900) return state.files;
        await wait(250);
      }
      return readAttachmentState().files;
    }
    function currentCourseInfo() {
      return {
        courseId: document.querySelector('#curCourseId')?.value || '',
        clazzId: document.querySelector('#curClazzId')?.value || '',
        cpi: document.querySelector('#curCpi')?.value || ''
      };
    }
    function chapterTitle(row) {
      return row.querySelector('.posCatalog_name')?.textContent.trim() ||
        row.querySelector('[title]')?.getAttribute('title')?.trim() ||
        row.textContent.trim();
    }
    async function openChapter(chapterId, info) {
      if (typeof window.getTeacherAjax !== 'function') return false;
      window.getTeacherAjax(info.courseId, info.clazzId, chapterId, info.cpi, '', '', false);
      const chapterReady = await waitUntil(() =>
        currentChapterId() === chapterId &&
        !!document.querySelector('#prev_tab .prev_ul li[cardid], #iframe'), 16000);
      if (!chapterReady) return false;
      return waitUntil(() => cardFrameIsLoaded(chapterId, 0), 16000);
    }
    async function scanAllCourse() {
      if (coursewareScanRunning) return;
      const info = currentCourseInfo();
      const rows = chapterRows().filter(row => /^cur.+/.test(row.id));
      if (!info.courseId || !info.clazzId || !info.cpi || !rows.length) {
        setStatus('没有识别到课程目录或课程参数。');
        return;
      }
      if (!confirm('将按顺序打开 ' + rows.length + ' 个章节的卡片来查找课件。扫描期间页面会切换，结束后会尝试回到当前章节和卡片。继续吗？')) return;

      coursewareScanRunning = true;
      stopRequested = false;
      scanButton.disabled = true;
      stopButton.disabled = false;
      const wasEnabled = enabled;
      const originalChapter = currentChapterId();
      const originalCard = activeCardId();
      const originalCardIndex = [...document.querySelectorAll('#prev_tab .prev_ul li[cardid]')]
        .findIndex(tab => tab.getAttribute('cardid') === originalCard);
      if (enabled) {
        enabled = false;
        window.videoAutoPlay = 0;
      }
      status('开始扫描；自动切换已暂时暂停');
      try {
        for (let rowIndex = 0; rowIndex < rows.length && !stopRequested; rowIndex++) {
          const row = rows[rowIndex];
          const chapterId = row.id.slice(3);
          const chapter = chapterTitle(row);
          setStatus('扫描章节 ' + (rowIndex + 1) + '/' + rows.length + '：' + chapter);
          const opened = await openChapter(chapterId, info);
          if (!opened) {
            setStatus('章节加载超时，跳过：' + chapter);
            await wait(350);
            continue;
          }
          const tabs = [...document.querySelectorAll('#prev_tab .prev_ul li[cardid]')];
          if (!tabs.length) {
            const files = await waitForCardFiles(chapterId, 0);
            mergeItems(files.map(file => ({ ...file, chapter, card: '' })));
            continue;
          }
          for (let cardIndex = 0; cardIndex < tabs.length && !stopRequested; cardIndex++) {
            const tab = tabs[cardIndex];
            const cardId = tab.getAttribute('cardid');
            const card = tab.getAttribute('title') || tab.textContent.trim() || ('卡片' + (cardIndex + 1));
            if (cardIndex > 0 && typeof window.changeDisplayContent === 'function') {
              window.changeDisplayContent(cardIndex + 1, tabs.length, chapterId,
                info.courseId, info.clazzId, '');
              await waitUntil(() => activeCardId() === cardId &&
                cardFrameIsLoaded(chapterId, cardIndex), 16000);
            }
            const files = await waitForCardFiles(chapterId, cardIndex);
            mergeItems(files.map(file => ({ ...file, chapter, card })));
            setStatus('扫描章节 ' + (rowIndex + 1) + '/' + rows.length +
              '，卡片 ' + (cardIndex + 1) + '/' + tabs.length + ' · 已找到 ' + foundItems.length + ' 个文件');
          }
          await wait(250);
        }
      } catch (error) {
        setStatus('扫描中断：' + (error?.message || '页面结构读取失败'));
      } finally {
        const wasStopped = stopRequested;
        stopRequested = false;
        if (originalChapter && originalChapter !== currentChapterId()) {
          try {
            await openChapter(originalChapter, info);
            const restoredTabs = [...document.querySelectorAll('#prev_tab .prev_ul li[cardid]')];
            if (originalCardIndex >= 0 && originalCardIndex < restoredTabs.length &&
                typeof window.changeDisplayContent === 'function') {
              window.changeDisplayContent(originalCardIndex + 1, restoredTabs.length, originalChapter,
                info.courseId, info.clazzId, '');
              await waitUntil(() => activeCardId() === originalCard &&
                cardFrameIsLoaded(originalChapter, originalCardIndex), 16000);
            }
          } catch {}
        } else if (originalCard && originalCard !== activeCardId()) {
          const restoredTabs = [...document.querySelectorAll('#prev_tab .prev_ul li[cardid]')];
          const index = restoredTabs.findIndex(tab => tab.getAttribute('cardid') === originalCard);
          if (index >= 0 && typeof window.changeDisplayContent === 'function') {
            try {
              window.changeDisplayContent(index + 1, restoredTabs.length, originalChapter,
                info.courseId, info.clazzId, '');
              await waitUntil(() => activeCardId() === originalCard &&
                cardFrameIsLoaded(originalChapter, index), 16000);
            } catch {}
          }
        }
        enabled = wasEnabled;
        window.videoAutoPlay = enabled ? 1 : 0;
        stopRequested = wasStopped;
        coursewareScanRunning = false;
        scanButton.disabled = false;
        stopButton.disabled = true;
        if (stopRequested) setStatus('扫描已停止，已保留当前找到的 ' + foundItems.length + ' 个文件。');
        else setStatus('扫描完成，共找到 ' + foundItems.length + ' 个可下载文件。');
        status(enabled ? '课件扫描结束，自动切换已恢复' : '课件扫描结束');
        if (enabled) tryPlayHere();
      }
    }
    async function downloadSelected() {
      const selected = [...itemsEl.querySelectorAll('input[type="checkbox"]:checked')]
        .map(check => foundItems[Number(check.dataset.index)]).filter(Boolean);
      if (!selected.length) {
        setStatus('先勾选要下载的课件。');
        return;
      }
      downloadButton.disabled = true;
      let completed = 0;
      let failed = 0;
      for (const item of selected) {
        try {
          const statusUrl = '/ananas/status/' + encodeURIComponent(item.objectid) +
            '?flag=normal&_dc=' + Date.now();
          const statusResponse = await fetch(statusUrl, { credentials: 'include' });
          if (!statusResponse.ok) throw new Error('文件状态请求失败：HTTP ' + statusResponse.status);
          const data = await statusResponse.json();
          const rawUrl = data.download || data.downPath || data.url;
          if (!rawUrl) throw new Error('学习通没有返回文件下载地址');
          const fileUrl = new URL(String(rawUrl).replace(/^http:/i, 'https:'), location.href).href;
          const fileResponse = await fetch(fileUrl, { credentials: 'omit' });
          if (!fileResponse.ok) throw new Error('文件下载失败：HTTP ' + fileResponse.status);
          const blob = await fileResponse.blob();
          const objectUrl = URL.createObjectURL(blob);
          const link = document.createElement('a');
          link.href = objectUrl;
          link.download = cleanName(item.name);
          document.body.appendChild(link);
          link.click();
          link.remove();
          setTimeout(() => URL.revokeObjectURL(objectUrl), 120000);
          completed++;
          setStatus('下载中 ' + completed + '/' + selected.length + '：' + item.name);
        } catch (error) {
          failed++;
          setStatus('下载失败：' + item.name + ' · ' + (error?.message || '请求失败'));
        }
        await wait(450);
      }
      downloadButton.disabled = false;
      setStatus('下载已发起：成功 ' + completed + ' 个，失败 ' + failed + ' 个；若浏览器询问，请允许此站点批量下载。');
    }

    saveButton.addEventListener('click', () => {
      box.style.display = box.style.display === 'none' ? 'block' : 'none';
    });
    box.querySelector('[data-role="close"]').addEventListener('click', () => { box.style.display = 'none'; });
    scanButton.addEventListener('click', scanAllCourse);
    stopButton.addEventListener('click', () => {
      stopRequested = true;
      stopButton.disabled = true;
      setStatus('正在停止并恢复扫描前位置…');
    });
    selectButton.addEventListener('click', () => {
      const checks = [...itemsEl.querySelectorAll('input[type="checkbox"]')];
      const selectAll = checks.some(check => !check.checked);
      checks.forEach(check => { check.checked = selectAll; });
      selectButton.textContent = selectAll ? '取消全选' : '全选';
    });
    downloadButton.addEventListener('click', downloadSelected);
  }

  initCoursewareSaver();
})();
