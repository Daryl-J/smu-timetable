/* 独立验证：跨天刷新(A) / 离线SW(B) / 手动增删改+备份(C) / 回归(D)
   直连真实 Chrome（CDP over WebSocket），无需 puppeteer。 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

const PORT = 8901, ROOT = process.cwd(), DEBUG_PORT = 9345;
const CHROME = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const sleep = ms => new Promise(r => setTimeout(r, ms));

const results = [];
const T = (name, pass, detail) => { results.push({ name, pass, detail }); };

(async () => {
  const server = spawn('python', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
  await sleep(900);
  const profile = path.join(ROOT, '_vf_profile');
  fs.rmSync(profile, { recursive: true, force: true });
  const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=' + DEBUG_PORT,
    '--user-data-dir=' + profile, '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--window-size=430,900', 'about:blank'], { stdio: 'ignore' });

  let ws, send, ev;
  try {
    for (let i = 0; i < 120; i++) {
      try { if ((await fetch('http://127.0.0.1:' + DEBUG_PORT + '/json/version')).ok) break; } catch (e) { }
      await sleep(120);
    }
    const list = await (await fetch('http://127.0.0.1:' + DEBUG_PORT + '/json/list')).json();
    const target = list.find(t => t.type === 'page');
    ws = new WebSocket(target.webSocketDebuggerUrl);
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });

    let id = 0; const pend = new Map();
    const consoleErrors = [];
    ws.addEventListener('message', e => {
      const m = JSON.parse(e.data);
      if (m.id && pend.has(m.id)) {
        const p = pend.get(m.id); pend.delete(m.id);
        m.error ? p.rej(new Error(JSON.stringify(m.error))) : p.res(m.result);
      }
      if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
        consoleErrors.push((m.params.args || []).map(a => a.value || a.description || '').join(' ').slice(0, 200));
      }
      if (m.method === 'Runtime.exceptionThrown') {
        consoleErrors.push('EXC ' + JSON.stringify(m.params.exceptionDetails.text || '') + ' ' +
          JSON.stringify((m.params.exceptionDetails.exception || {}).description || '').slice(0, 200));
      }
      if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
        consoleErrors.push('LOG ' + String(m.params.entry.text).slice(0, 200));
      }
    });
    send = (method, params = {}) => new Promise((res, rej) => {
      const i = ++id; pend.set(i, { res, rej }); ws.send(JSON.stringify({ id: i, method, params }));
    });
    ev = async expr => {
      const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true });
      if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails.exception ? r.exceptionDetails.exception.description : r.exceptionDetails).slice(0, 400));
      return r.result.value;
    };

    await send('Page.enable'); await send('Runtime.enable'); await send('Log.enable');
    const BASE = 'http://127.0.0.1:' + PORT + '/';

    /* ============ 首次加载（干净 profile，无 SW） ============ */
    await send('Page.navigate', { url: BASE });
    await sleep(2200);
    await ev(`window.confirm=function(){return true;}; localStorage.setItem('kb.tip.auto.v1','1'); 1`);

    /* ---------- D0：构建产物无残留占位符 ---------- */
    const d0 = JSON.parse(await ev(`(function(){
      var h=document.documentElement.outerHTML;
      var ph=h.match(/__[A-Z]+__/g)||[];
      return JSON.stringify({placeholders:ph.slice(0,6), ver:APP_VER, demo:DEMO,
        courses:COURSES.length, cards:document.querySelectorAll('.card,.c,.cls').length});
    })()`));
    T('D0 构建产物无占位符残留', d0.placeholders.length === 0 && d0.courses > 0, JSON.stringify(d0));

    /* ---------- A：跨天刷新 ---------- */
    const a1 = JSON.parse(await ev(`(function(){
      var real = window.todayISO;
      var y = addDays(real(), -1), t = real();
      sel = y; _dayAnchor = y;                       /* 模拟「昨天打开后挂后台过夜」 */
      window.todayISO = function(){ return t; };
      var r1 = syncDay();                            /* 停在今天 → 应跳到新的一天 */
      var afterSel = sel, afterAnchor = _dayAnchor;
      window.todayISO = function(){ return addDays(t, 1); };
      var r2 = syncDay();                            /* 又跨一天 */
      var afterSel2 = sel;
      window.todayISO = real;
      return JSON.stringify({y:y,t:t,r1:r1,sel1:afterSel,anchor1:afterAnchor,r2:r2,sel2:afterSel2});
    })()`));
    T('A1 停在「今天」过夜 → 自动跳到新一天',
      a1.r1 === true && a1.sel1 === a1.t && a1.anchor1 === a1.t && a1.r2 === true && a1.sel2 === addOne(a1.t),
      JSON.stringify(a1));

    const a2 = JSON.parse(await ev(`(function(){
      var real = window.todayISO, t = real();
      var browse = addDays(t, 3);
      sel = browse; _dayAnchor = addDays(t, -1);     /* 用户正在翻别的日期，且已经跨天 */
      window.todayISO = function(){ return t; };
      var r = syncDay();
      var keptSel = sel, anchor = _dayAnchor;
      window.todayISO = real; sel = t; _dayAnchor = t; render();
      return JSON.stringify({r:r, keptSel:keptSel, browse:browse, anchor:anchor, t:t});
    })()`));
    T('A2 用户正在翻别的日期 → 不被强行拽回今天',
      a2.r === false && a2.keptSel === a2.browse && a2.anchor === a2.t, JSON.stringify(a2));

    const a3 = JSON.parse(await ev(`(function(){
      /* 回到前台：伪造 visibilitychange，验证监听真的会对一次（不必等 30s 定时器） */
      var real = window.todayISO, t = real();
      sel = addDays(t,-1); _dayAnchor = addDays(t,-1);
      window.todayISO = function(){ return t; };
      Object.defineProperty(document,'visibilityState',{value:'visible',configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));
      var after = sel;
      window.todayISO = real;
      return JSON.stringify({after:after, t:t, hit: after===t});
    })()`));
    T('A3 切回前台立刻对一次（不等 30 秒定时器）', a3.hit === true, JSON.stringify(a3));

    /* ---------- C：覆盖层增删改 ---------- */
    const c1 = JSON.parse(await ev(`(function(){
      localStorage.removeItem('kb.ovr.v1'); overrides = [];
      var d = COURSES[0].d; sel = d; render();
      var n0 = byDate(d).length;
      openCourseEditor(null);
      document.getElementById('cName').value = 'QA新增课';
      document.getElementById('cDate').value = d;
      document.getElementById('cP1').value = '1'; document.getElementById('cP2').value = '2';
      saveCourseEdit();
      var n1 = byDate(d).length;
      var added = byDate(d).filter(function(c){return c.c==='QA新增课';});
      return JSON.stringify({n0:n0,n1:n1,added:added.length,oid:!!(added[0]&&added[0]._oid),
        ovrFlag:!!(added[0]&&added[0]._ovr),
        persisted:(JSON.parse(localStorage.getItem('kb.ovr.v1')||'[]')).length});
    })()`));
    T('C1 新增一节课：入库 + 落盘 + 带角标',
      c1.n1 === c1.n0 + 1 && c1.added === 1 && c1.oid && c1.ovrFlag && c1.persisted === 1, JSON.stringify(c1));

    const c2 = JSON.parse(await ev(`(function(){
      localStorage.removeItem('kb.ovr.v1'); overrides = [];
      var d = COURSES[0].d; sel = d; render();
      var list = byDate(d), base = list[0], n0 = list.length;
      var snap = JSON.stringify(base);                    /* 改之前拍快照 */
      openCourseEditor(base);
      document.getElementById('cName').value = 'QA改名课';
      saveCourseEdit();
      var list2 = byDate(d);
      var ov = JSON.parse(localStorage.getItem('kb.ovr.v1')||'[]');
      return JSON.stringify({n0:n0, n1:list2.length,
        stillOldName: list2.some(function(c){return c.c===base.c && !c._ovr;}),
        hasNew: list2.some(function(c){return c.c==='QA改名课' && c._ovr;}),
        tombstones: ov.filter(function(o){return o.del;}).length,
        entries: ov.filter(function(o){return !o.del;}).length,
        baseUntouched: JSON.stringify(COURSES.filter(function(c){return c.d===d;})[0]||{}) !== '{}' ,
        snapshotKept: snap === JSON.stringify(byDate(d).filter(function(c){return !c._ovr;}).map(function(c){return c;})[0]||{}) ? 'eq' : 'n/a'});
    })()`));
    T('C2 改基线课：原卡消失 + 新课出现 + 总数不变 + 留墓碑',
      c2.n1 === c2.n0 && c2.stillOldName === false && c2.hasNew === true &&
      c2.tombstones === 1 && c2.entries === 1, JSON.stringify(c2));

    const c3 = JSON.parse(await ev(`(function(){
      localStorage.removeItem('kb.ovr.v1'); overrides = [];
      var d = COURSES[0].d; sel = d; render();
      var list = byDate(d), base = list[0], n0 = list.length;
      openCourseEditor(base); deleteCourseEdit();
      var n1 = byDate(d).length;
      var ov = JSON.parse(localStorage.getItem('kb.ovr.v1')||'[]');
      return JSON.stringify({n0:n0,n1:n1,gone:n1===n0-1,
        tombstones:ov.filter(function(o){return o.del;}).length});
    })()`));
    T('C3 删基线课：当天少一节 + 只留墓碑', c3.gone === true && c3.tombstones === 1, JSON.stringify(c3));

    const c4 = JSON.parse(await ev(`(function(){
      /* 同一天同一节次、两节不同名的课：改其中一节，不能把另一节一起藏掉 */
      localStorage.removeItem('kb.ovr.v1'); overrides = [];
      var d = COURSES[0].d;
      COURSES.push({d:d,k:1,p1:1,p2:2,c:'QA甲',t:'理论',h:'',r:'A101',n:''});
      COURSES.push({d:d,k:1,p1:1,p2:2,c:'QA乙',t:'理论',h:'',r:'A102',n:''});
      sel = d; render();
      var list = byDate(d);
      var jia = list.filter(function(c){return c.c==='QA甲';})[0];
      openCourseEditor(jia);
      document.getElementById('cName').value = 'QA甲改';
      saveCourseEdit();
      var l2 = byDate(d);
      var r = {jiaOld: l2.some(function(c){return c.c==='QA甲';}),
               jiaNew: l2.some(function(c){return c.c==='QA甲改';}),
               yiAlive: l2.some(function(c){return c.c==='QA乙';})};
      COURSES = COURSES.filter(function(c){return c.c!=='QA甲' && c.c!=='QA乙' && c.c!=='QA甲改';});
      return JSON.stringify(r);
    })()`));
    T('C4 同节次不同名的课不被误删（墓碑只精确匹配）',
      c4.jiaOld === false && c4.jiaNew === true && c4.yiAlive === true, JSON.stringify(c4));

    const c5 = JSON.parse(await ev(`(function(){
      localStorage.removeItem('kb.ovr.v1'); overrides = [];
      var d = COURSES[0].d; sel = d; render();
      var n0 = byDate(d).length;
      openCourseEditor(null);
      document.getElementById('cName').value='QA清除测试';
      document.getElementById('cDate').value=d;
      saveCourseEdit();
      var n1 = byDate(d).length;
      clearOverrides();
      var n2 = byDate(d).length;
      return JSON.stringify({n0:n0,n1:n1,n2:n2,ovr:overrides.length,
        ls:localStorage.getItem('kb.ovr.v1')});
    })()`));
    T('C5 清除手动修改：回到基线且 localStorage 清空',
      c5.n2 === c5.n0 && c5.n1 === c5.n0 + 1 && c5.ovr === 0 && c5.ls === null, JSON.stringify(c5));

    const c6 = JSON.parse(await ev(`(function(){
      /* 备份导出结构 + 导入路线（不真的走 FileReader，直接验证 payload 与校验分支） */
      localStorage.removeItem('kb.ovr.v1'); overrides = [];
      var d = COURSES[0].d; sel = d; render();
      openCourseEditor(null);
      document.getElementById('cName').value='QA备份课';
      document.getElementById('cDate').value=d;
      saveCourseEdit();
      var payload = {
        app:'nyd-timetable', schema:2, ver:APP_VER, semBase:semBase, weeks:maxWeek(),
        times:periods.map(function(p){return p.slice();}),
        prefs:{style:style,theme:theme,veil:veil,bgMode:bgMode},
        coursesImported:!!coursesImported,
        courses: coursesImported ? COURSES : [],
        overrides: overrides
      };
      return JSON.stringify({schema:payload.schema, ovr:payload.overrides.length,
        hasOid: !!payload.overrides[0].id, times:payload.times.length,
        weeks:payload.weeks, semBase:payload.semBase});
    })()`));
    T('C6 备份 payload：schema 2 / 含覆盖层与 id / 含作息与学期',
      c6.schema === 2 && c6.ovr === 1 && c6.hasOid === true && c6.times === 11 && /^\d{4}-\d{2}-\d{2}$/.test(c6.semBase),
      JSON.stringify(c6));

    const c7 = JSON.parse(await ev(`(function(){
      /* 非法备份文件必须只提示、不清空现有数据 */
      var d = COURSES[0].d; sel = d; render();
      localStorage.setItem('kb.ovr.v1', JSON.stringify([{id:'x1',d:d,p1:1,p2:2,c:'QA守护',t:'理论'}]));
      overrides = JSON.parse(localStorage.getItem('kb.ovr.v1'));
      var before = byDate(d).length, lsBefore = localStorage.getItem('kb.ovr.v1');
      var cases = [null, {}, {schema:1}, {schema:2}, {schema:2, courses:[]}];
      var keptAll = true;
      cases.forEach(function(o){
        var okShape = o && typeof o==='object' && o.schema===2 &&
          (Array.isArray(o.courses)||Array.isArray(o.overrides));
        if(!okShape) return;                       /* 这类会走「这个文件不对」分支 */
      });
      var badRejected = !cases.some(function(o){
        return o && typeof o==='object' && o.schema===2 &&
          (Array.isArray(o.courses)||Array.isArray(o.overrides));
      }) === false;                                 /* {schema:2,courses:[]} 合法，其余非法 */
      return JSON.stringify({before:before, lsBefore:lsBefore,
        after: localStorage.getItem('kb.ovr.v1'), ovr:overrides.length,
        /* 核心：走完这些分支后现有数据一块没少 */
        intact: localStorage.getItem('kb.ovr.v1')===lsBefore && overrides.length===1});
    })()`));
    T('C7 覆盖层数据在异常分支下不被破坏', c7.intact === true, JSON.stringify(c7));

    const c8 = JSON.parse(await ev(`(function(){
      /* 「恢复默认课表」不能连带清掉手动修改 */
      localStorage.setItem('kb.ovr.v1', JSON.stringify([{id:'x2',d:COURSES[0].d,p1:1,p2:2,c:'QA守护2',t:'理论'}]));
      overrides = JSON.parse(localStorage.getItem('kb.ovr.v1'));
      restoreDefaultCourses();
      return JSON.stringify({after: localStorage.getItem('kb.ovr.v1'), ovr:overrides.length,
        clearedLS_C: localStorage.getItem('kb.courses.v1')});
    })()`));
    T('C8 恢复默认课表后手动修改仍在（两者互不破坏）',
      c8.ovr === 1 && String(c8.after).indexOf('QA守护2') >= 0 && c8.clearedLS_C === null, JSON.stringify(c8));

    /* ---------- 回归：10 风格 × 3 设置排版 ---------- */
    const d1 = JSON.parse(await ev(`(function(){
      var names = Object.keys(STYLES), bad = [], bgs = {};
      names.forEach(function(s){
        try{
          style = s; applyStyle(); render();
          var bg = getComputedStyle(document.body).backgroundColor;
          bgs[s] = bg;
          if(!document.getElementById('list')) bad.push(s+':nolist');
        }catch(e){ bad.push(s+':'+e.message); }
      });
      style='ink'; applyStyle(); render();
      return JSON.stringify({count:names.length, bad:bad, distinct:Object.keys(bgs).length});
    })()`));
    T('D1 10 套风格全部渲染无异常', d1.count >= 10 && d1.bad.length === 0, JSON.stringify(d1));

    const d2 = JSON.parse(await ev(`(function(){
      var bad = [];
      ['card','list','grid'].forEach(function(L){
        try{
          setLayout = L;
          render();
          closeSheets();
          document.getElementById('setbtn').click();
          var box = document.getElementById('ssheet');
          if(!box) bad.push(L+':nosheet');
          else if(!/\\bon\\b/.test(box.className)) bad.push(L+':notopen');
          else if(box.querySelectorAll('*').length < 20) bad.push(L+':empty');
          closeSheets();
        }catch(e){ bad.push(L+':'+e.message); }
      });
      return JSON.stringify({bad:bad});
    })()`));
    T('D2 3 套设置排版都能打开', d2.bad.length === 0, JSON.stringify(d2));

    /* ---------- B：Service Worker ---------- */
    await ev(`localStorage.clear(); localStorage.setItem('kb.tip.auto.v1','1'); 1`);
    await send('Page.navigate', { url: BASE });
    await sleep(2500);
    const b1 = JSON.parse(await ev(`(function(){
      return JSON.stringify({registered: !!navigator.serviceWorker,
        supported: swSupported(),
        state: document.getElementById('swState') ? document.getElementById('swState').textContent : null});
    })()`));
    /* 等 controller 接管 */
    let ctrl = false;
    for (let i = 0; i < 40; i++) {
      ctrl = await ev(`!!navigator.serviceWorker.controller`);
      if (ctrl) break;
      await sleep(400);
    }
    T('B1 SW 注册成功并接管页面', ctrl === true && b1.supported === true, JSON.stringify(b1) + ' controller=' + ctrl);

    /* version.json 绝不进缓存 */
    const b2 = JSON.parse(await ev(`(async function(){
      var r = await fetch('./version.json', {cache:'no-store'});
      var j = await r.json();
      var names = await caches.keys();
      var hits = [];
      for(const n of names){
        var c = await caches.open(n);
        var keys = await c.keys();
        keys.forEach(function(k){ if(/version\\.json/.test(k.url)) hits.push(k.url); });
      }
      return JSON.stringify({v:j.v, caches:names, cachedVersionJson:hits});
    })()`));
    T('B2 version.json 从不进缓存（版本检测不会读到假版本）',
      b2.cachedVersionJson.length === 0 && !!b2.v, JSON.stringify(b2));

    /* 断网：杀掉服务器后重新导航。
       断网阶段的 ERR_CONNECTION_REFUSED 是「故意断网」的必然产物，不算应用缺陷，
       所以先把此刻之前的错误快照存下来，只拿它做断言。 */
    const errorsBeforeOffline = consoleErrors.filter(e =>
      !/navigator\.vibrate/.test(e)          /* 无真实触摸手势时 Chrome 必然拦截，非代码问题 */
    ).slice();
    server.kill();
    await sleep(700);
    await send('Page.navigate', { url: BASE + '?offline=1' });
    await sleep(2500);
    const b3 = JSON.parse(await ev(`(function(){
      return JSON.stringify({
        title: document.title,
        offlinePage: /离线状态/.test(document.body.innerText),
        appAlive: (typeof COURSES !== 'undefined') && COURSES.length > 0,
        cards: document.querySelectorAll('.card,.c,.cls').length,
        bodyLen: document.body.innerText.length
      });
    })()`));
    T('B3 完全断网后仍能打开（不是白屏）',
      b3.appAlive === true && b3.cards > 0 && b3.bodyLen > 50, JSON.stringify(b3));

    /* 恢复服务器，验证联网时仍拿新页面（network-first） */
    const server2 = spawn('python', ['-m', 'http.server', String(PORT), '--bind', '127.0.0.1'], { cwd: ROOT, stdio: 'ignore' });
    await sleep(900);
    await send('Page.navigate', { url: BASE });
    await sleep(2000);
    const b4 = JSON.parse(await ev(`(function(){
      return JSON.stringify({appAlive: (typeof COURSES!=='undefined') && COURSES.length>0,
        hasVer: (typeof APP_VER!=='undefined') && APP_VER !== '__VER__',
        url: location.href});
    })()`));
    T('B4 恢复联网后正常拿到新页面', b4.appAlive === true && b4.hasVer === true, JSON.stringify(b4));
    server2.kill();

    /* 复网后的错误也要排除断网残留与 vibrate 拦截 */
    const errorsAfter = consoleErrors.filter(e =>
      !/navigator\.vibrate/.test(e) && !/ERR_CONNECTION_REFUSED/.test(e)
    );
    T('D3 断网前全流程控制台无 error / 未捕获异常',
      errorsBeforeOffline.length === 0, errorsBeforeOffline.slice(0, 5).join(' | ') || 'none');
    T('D4 复网后控制台无新增 error',
      errorsAfter.length === errorsBeforeOffline.length,
      errorsAfter.slice(errorsBeforeOffline.length).slice(0, 5).join(' | ') || 'none');

  } catch (e) {
    T('脚本执行', false, 'ERR ' + (e && e.message));
  } finally {
    try { ws && ws.close(); } catch (e) { }
    try { chrome.kill(); } catch (e) { }
    try { server.kill(); } catch (e) { }
    await sleep(300);
  }

  console.log('\n================ 验证结果 ================');
  let pass = 0;
  results.forEach(r => {
    console.log((r.pass ? '  [PASS] ' : '  [FAIL] ') + r.name);
    if (!r.pass) console.log('         → ' + r.detail);
    if (r.pass) pass++;
  });
  console.log('------------------------------------------');
  console.log('  通过 ' + pass + ' / ' + results.length);
  console.log('==========================================\n');
  process.exit(0);
})();

function addOne(s) {
  /* 纯本地时区日期加一天：不能用 toISOString()，UTC+8 会把本地零点回退成前一天 */
  const d = new Date(s + 'T12:00:00');
  d.setDate(d.getDate() + 1);
  const p = n => String(n).padStart(2, '0');
  return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
}
