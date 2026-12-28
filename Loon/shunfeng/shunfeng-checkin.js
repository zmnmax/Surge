// 顺丰速运签到（Loon）
// 微信小程序「顺丰速运+」每日签到 + 积分任务：
// 1. 获取凭证：打开小程序进「我的 → 积分」时，从 mcs-mimp-web.sf-express.com 请求
//    保存 sessionId 等 Cookie，从 ucmp.sf-express.com 请求保存 suuid（查积分用），可关。
// 2. 每日签到：两条独立签到通道都走（integralSignV2Service/sign +
//    integralTaskSignPlusService/automaticSignFetchPackage 礼包）。
// 3. 积分任务：扫 channelType 1-4 全部任务，未完成的逐个 finishTask 上报 +
//    fetchIntegral 领分；需真实寄件/下单/消耗积分的任务默认跳过，
//    参数「尝试全部任务」打开则全部尝试（服务端会拒绝未真实完成的）。
// 接口与任务策略参考社区青龙脚本 yang7758258/ohhh_QL-Script 的 sf_qinglong.js（作者 Mist）。
// 凭证只保存在 Loon 本地 persistentStore，只发送给 sf-express.com 域名。
// 与 Surge 版 v1.4.6 逻辑一致：抓 activityRedirect 作候选长效链接，换新关自动跳转直接接新 session，验证成功才转正，失败回退现有凭证，无保活。

const STORE_KEY = "shunfeng_checkin_credential";
const LOGIN_URL_KEY = "shunfeng_checkin_login_url";
const CANDIDATE_URL_KEY = "shunfeng_checkin_candidate_url";
const MCS_HOST = "https://mcs-mimp-web.sf-express.com";
const UCM_HOST = "https://ucmp.sf-express.com";
const DEVICE_ID = "4fb7848b-4464-b178";
const WX_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49 NetType/WIFI Language/zh_CN miniProgram/wxd4185d00bf7e08ac";

// Loon 插件参数以对象传入：$argument = { doTasks: true, tryAll: false }
// 抓取脚本由请求触发（有 $request），定时/手动签到没有 $request。
const ARGS = (typeof $argument !== "undefined" && $argument && typeof $argument === "object") ? $argument : {};
const MODE = (typeof $request !== "undefined" && $request && $request.url) ? "capture" : "cron";
const OPT = {
  doTasks: ARGS.doTasks !== false,
  tryAll: ARGS.tryAll === true,
};

// 已知需真实业务行为/消耗积分的任务，默认跳过
const TASK_BLOCKLIST = {
  B0C30EA64EFB4828B6CD7BB6F002E6E5: "需真实发起 AI 寄件下单",
  D66A32227E964E959D19E52004A753F3: "需真实领取生活特权",
  D95612AEF0D44FEEBE7157017BDBCB1A: "需真实寄国际件",
  "1ED31ACAC5C24A1DAC8660D57701A146": "需真实用模板下单",
  "7A9A0EF217074583935DDB3D84C0DF97": "需真实设置顺丰ID",
  "5645921EFDAD48DE94950DD5DA6C6231": "需真实新增收件偏好",
  "90D8EC03765A422ABC99F01067479485": "需消耗 50 积分参与活动",
  A431239561DC456289C3E7C1F421DA12: "需消耗 260 积分参与活动",
};

function log(msg) {
  console.log("[顺丰签到] " + msg);
}

function notify(title, body) {
  log(title + "：" + body.replace(/\n/g, "；"));
  $notification.post(title, "", body);
}

function sleep(ms) {
  return new Promise(function (resolve) { setTimeout(resolve, ms); });
}

function post(url, headers, body) {
  return new Promise(function (resolve) {
    $httpClient.post({ url: url, headers: headers, body: JSON.stringify(body || {}), timeout: 15000, "auto-cookie": false }, function (error, response, data) {
      let json = null;
      try { json = JSON.parse(data || ""); } catch (e) {}
      resolve({ error: error, status: response && response.status, json: json });
    });
  });
}

function get(url, headers) {
  return new Promise(function (resolve) {
    $httpClient.get({ url: url, headers: headers, timeout: 15000, "auto-cookie": false }, function (error, response, data) {
      let json = null;
      try { json = JSON.parse(data || ""); } catch (e) {}
      resolve({ error: error, status: response && response.status, json: json });
    });
  });
}

// ---------- 抓取凭证 ----------
function capture() {
  try {
    const headers = $request.headers || {};
    const lower = {};
    Object.keys(headers).forEach(function (k) { lower[k.toLowerCase()] = headers[k]; });
    const reqUrl = $request.url || "";
    // 只记域名和路径、不记参数，方便定位登录跳转请求有没有出现
    try { const u = new URL(reqUrl); log("抓取请求 " + u.hostname + u.pathname); } catch (e) {}

    const captured = {};
    const cookie = lower["cookie"] || "";
    cookie.split(";").forEach(function (pair) {
      const i = pair.indexOf("=");
      if (i === -1) return;
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (["sessionId", "JSESSIONID", "_login_mobile_", "_login_user_id_"].indexOf(k) !== -1 && v) captured[k] = v;
    });
    if (lower["suuid"]) captured.suuid = lower["suuid"];
    if (lower["deviceid"]) captured.deviceid = lower["deviceid"];

    // 跳转链接只记参数名、不记参数值，方便判断带的是不是长效凭证
    if (/share\/(weChat|app)\/\w*Redirect/.test(reqUrl)) {
      try {
        const names = [];
        new URL(reqUrl).searchParams.forEach(function (v, k) { if (names.indexOf(k) === -1) names.push(k); });
        log("跳转链接参数名：" + (names.join(",") || "无"));
      } catch (e) {}
    }
    // activityRedirect 是候选长效链接，先单独存，签到时试换新、验证能登录才转正
    if (/share\/weChat\/activityRedirect/.test(reqUrl)) {
      if (($persistentStore.read(CANDIDATE_URL_KEY) || "") !== reqUrl) {
        $persistentStore.write(reqUrl, CANDIDATE_URL_KEY);
        log("候选长效链接已保存，待签到时验证换新");
        if (!$persistentStore.read(CANDIDATE_URL_KEY + "_notified")) {
          $persistentStore.write("1", CANDIDATE_URL_KEY + "_notified");
          notify("顺丰获取凭证", "候选长效链接已保存，待验证换新。");
        }
      }
    }
    // 长效登录链接单独存一个键，避免和并发的抓取请求共用一份存储互相覆盖
    if (/shareGiftReceiveRedirect|share\/app\/shareRedirect/.test(reqUrl)) {
      const oldLoginUrl = $persistentStore.read(LOGIN_URL_KEY) || "";
      if (oldLoginUrl !== reqUrl) {
        $persistentStore.write(reqUrl, LOGIN_URL_KEY);
        notify("顺丰获取凭证", "长效登录链接已保存，之后签到自动换新凭证，不用再重抓。");
      } else {
        log("长效登录链接已存在，未变化");
      }
    }

    if (Object.keys(captured).length) {
      // 写之前重新读最新存储再合并，只覆盖本次请求抓到的字段
      let fresh = {};
      try { fresh = JSON.parse($persistentStore.read(STORE_KEY) || "{}"); } catch (e) {}
      const oldSession = fresh.sessionId || fresh.JSESSIONID || "";
      const newSession = captured.sessionId || captured.JSESSIONID || "";
      const merged = Object.assign({}, fresh, captured);
      if (newSession && newSession !== oldSession) {
        // sessionId 变化（首次抓到或过期后重新抓到）时通知，10 分钟内只通知一次防刷屏
        const now = Date.now();
        if (!merged._notifiedAt || now - merged._notifiedAt > 10 * 60 * 1000) {
          merged._notifiedAt = now;
          notify("顺丰获取凭证", oldSession ? "凭证已更新。" : "凭证已抓齐，可关掉插件参数「开启获取凭证」。");
        }
      }
      $persistentStore.write(JSON.stringify(merged), STORE_KEY);
    }
  } catch (e) { log("抓取异常：" + (e && e.message ? e.message : e)); }
  $done();
}

// ---------- MCS 引擎 ----------
function mcsHeaders(cred) {
  let cookie = "sessionId=" + (cred.sessionId || cred.JSESSIONID || "") + "; JSESSIONID=" + (cred.JSESSIONID || cred.sessionId || "");
  if (cred._login_user_id_) cookie += "; _login_user_id_=" + cred._login_user_id_;
  if (cred._login_mobile_) cookie += "; _login_mobile_=" + cred._login_mobile_;
  return {
    "User-Agent": WX_UA,
    Accept: "application/json, text/plain, */*",
    "Content-Type": "application/json",
    syscode: "MCS-MIMP-CORE",
    timestamp: String(Date.now()),
    signature: "",
    channel: "mypoint",
    platform: "MINI_PROGRAM",
    Origin: MCS_HOST,
    Referer: MCS_HOST + "/up-member/newPoints",
    Cookie: cookie,
  };
}

function mcsPost(cred, service, action, body) {
  return post(MCS_HOST + "/mcs-mimp/commonPost/~" + service + "~" + action, mcsHeaders(cred), body);
}

function isExpired(r) {
  return r.json && String(r.json.errorCode) === "100111";
}

function errText(r) {
  const j = r.json || {};
  if (j.errorCode || j.errorMessage) return ((j.errorCode || "") + " " + (j.errorMessage || j.msg || "")).trim();
  return String(r.error || ("HTTP " + r.status));
}

async function taskList(cred) {
  const seen = {};
  const tasks = [];
  let totalPoint = null;
  let lastErr = "";
  for (const ct of ["1", "2", "3", "4"]) {
    const r = await mcsPost(cred, "memberNonactivity~integralTaskStrategyService", "queryPointTaskAndSignFromES", {
      channelType: ct,
      deviceId: cred.deviceid || DEVICE_ID,
    });
    if (isExpired(r)) return { expired: true, tasks: [] };
    const j = r.json || {};
    if (!(j.success && j.obj)) { lastErr = errText(r); continue; }
    if (totalPoint == null && j.obj.totalPoint != null) totalPoint = j.obj.totalPoint;
    (j.obj.taskTitleLevels || []).forEach(function (t) {
      if (!t.taskCode || seen[t.taskCode]) return;
      seen[t.taskCode] = true;
      tasks.push(t);
    });
  }
  if (!tasks.length) return { ok: false, reason: lastErr || "任务列表为空", tasks: [] };
  return { ok: true, totalPoint: totalPoint, tasks: tasks };
}

async function runTasks(cred, lines) {
  const tl = await taskList(cred);
  if (tl.expired) return { expired: true };
  if (!tl.ok) { lines.push("任务列表获取失败：" + tl.reason); return {}; }

  const todo = tl.tasks.filter(function (t) { return t.taskCode && t.status !== 3; });
  let doneCount = 0, donePoints = 0, skip = 0, needReal = 0;

  for (const t of todo) {
    const name = t.title || t.description || t.taskCode;
    if (!OPT.tryAll && TASK_BLOCKLIST[t.taskCode]) { skip++; continue; }

    await post(MCS_HOST + "/mcs-mimp/commonRoutePost/memberEs/taskRecord/finishTask", mcsHeaders(cred), { taskCode: t.taskCode });
    await sleep(400);
    const r = await mcsPost(cred, "memberNonactivity~integralTaskStrategyService", "fetchIntegral", {
      strategyId: t.strategyId,
      taskId: t.taskId,
      taskCode: t.taskCode,
      deviceId: cred.deviceid || DEVICE_ID,
    });
    if (isExpired(r)) return { expired: true };
    const j = r.json || {};
    const code = String(j.errorCode || "");
    if (j.success === true && j.obj && j.obj.point) {
      doneCount++;
      donePoints += j.obj.point;
      lines.push("任务「" + name + "」+" + j.obj.point + " 分");
    } else if (code === "600006" || /任务未完成/.test(j.errorMessage || "")) {
      needReal++;
    }
    await sleep(400);
  }

  if (doneCount) lines.push("积分任务完成 " + doneCount + " 个，共 +" + donePoints + " 分");
  else lines.push("积分任务无可自动完成项（未完成 " + todo.length + " 个）");
  if (needReal) lines.push(needReal + " 个任务需真实寄件/下单才能完成");
  if (skip) lines.push("跳过 " + skip + " 个需真实操作/消耗积分的任务");
  if (tl.totalPoint != null && !cred.suuid) lines.push("当前积分约 " + tl.totalPoint);
  return {};
}

async function queryPoint(cred) {
  if (!cred.suuid) return null;
  const r = await get(UCM_HOST + "/cx-wechat-member/member/memGrade/queryPoint?flag=2", {
    "User-Agent": WX_UA,
    Accept: "application/json",
    appid: "wxapp-valid-0328",
    sign: "",
    noncestr: Math.random().toString(36).slice(2, 18),
    "wxapp-version": "V17.79",
    envversion: "release",
    xweb_xhr: "1",
    deviceid: cred.deviceid || DEVICE_ID,
    suuid: cred.suuid,
    Referer: "https://servicewechat.com/wxd4185d00bf7e08ac/738/page-frame.html",
  });
  const o = r.json && r.json.obj;
  if (!o) return null;
  return o.usablePoint != null ? o.usablePoint : o.point;
}

// 用长效登录链接换新 session，只改传入的 cred 对象、不写存储，调用方验证后再保存
function refreshSession(cred, url) {
  return new Promise(function (resolve) {
    if (!url) return resolve(false);
    $httpClient.get({ url: url, headers: { "User-Agent": WX_UA }, timeout: 15000, "auto-redirect": false, "auto-cookie": false }, function (error, response) {
      if (error || !response) return resolve(false);
      const sc = (response.headers && (response.headers["Set-Cookie"] || response.headers["set-cookie"])) || "";
      const scNames = String(Array.isArray(sc) ? sc.join(", ") : sc).split(/,(?=[^;]+?=)/).map(function (p) { const i = p.indexOf("="); return i > 0 ? p.slice(0, i).trim() : ""; }).filter(Boolean);
      log("换新响应状态：" + response.status + "，Set-Cookie：" + (scNames.join(",") || "无"));
      let got = false;
      String(Array.isArray(sc) ? sc.join(", ") : sc).split(/,(?=[^;]+?=)/).forEach(function (part) {
        const m = part.match(/(sessionId|JSESSIONID|_login_mobile_|_login_user_id_)=([^;]+)/);
        if (m && m[2]) { cred[m[1]] = m[2].trim(); got = true; }
      });
      if (got) {
        cred._refreshedAt = Date.now();
        log("已用登录链接换新 session");
      }
      resolve(got);
    });
  });
}

// ---------- 主流程 ----------
async function main() {
  log("每日签到开始");
  let cred = {};
  try { cred = JSON.parse($persistentStore.read(STORE_KEY) || "{}"); } catch (e) {}
  const storedLoginUrl = $persistentStore.read(LOGIN_URL_KEY) || "";
  if (storedLoginUrl) cred.loginUrl = storedLoginUrl;
  else if (cred.loginUrl) $persistentStore.write(cred.loginUrl, LOGIN_URL_KEY);
  const candidateUrl = $persistentStore.read(CANDIDATE_URL_KEY) || "";
  log("长效登录链接：" + (cred.loginUrl ? "有" : "无") + "，候选链接：" + (candidateUrl ? "有" : "无"));
  if (!cred.sessionId && !cred.JSESSIONID && !cred.loginUrl && !candidateUrl) {
    notify("顺丰签到失败", "还没抓到凭证：进顺丰小程序「我的 → 积分」停几秒再试。");
    $done();
    return;
  }

  const lines = [];
  try {
    if (cred.loginUrl) {
      if (await refreshSession(cred, cred.loginUrl)) $persistentStore.write(JSON.stringify(cred), STORE_KEY);
    } else if (candidateUrl) {
      // 候选链接先在副本上试换新并验证登录，成功才转正，失败不影响现有凭证
      const trial = Object.assign({}, cred);
      let promoted = false;
      if (await refreshSession(trial, candidateUrl)) {
        const tp = await post(MCS_HOST + "/mcs-mimp/ifLogin", mcsHeaders(trial), {});
        if (!tp.error && tp.json && tp.json.success && tp.json.obj && tp.json.obj.loginStatus === 1) {
          cred = trial;
          cred.loginUrl = candidateUrl;
          $persistentStore.write(candidateUrl, LOGIN_URL_KEY);
          $persistentStore.write(JSON.stringify(cred), STORE_KEY);
          promoted = true;
          lines.push("长效链接换新成功");
          log("候选链接换新成功，已转正为长效登录链接");
        }
      }
      if (!promoted) log("候选链接换新失败，回退现有凭证");
    }
    let probe = await post(MCS_HOST + "/mcs-mimp/ifLogin", mcsHeaders(cred), {});
    if (probe.error) { await sleep(5000); probe = await post(MCS_HOST + "/mcs-mimp/ifLogin", mcsHeaders(cred), {}); }
    if (probe.error) {
      notify("顺丰签到失败", "网络失败（" + probe.error + "），稍后手动运行重试。");
      $done();
      return;
    }
    if (isExpired(probe) || !(probe.json && probe.json.success && probe.json.obj && probe.json.obj.loginStatus === 1)) {
      if (cred.loginUrl && await refreshSession(cred, cred.loginUrl)) {
        $persistentStore.write(JSON.stringify(cred), STORE_KEY);
        probe = await post(MCS_HOST + "/mcs-mimp/ifLogin", mcsHeaders(cred), {});
      }
    }
    if (isExpired(probe) || !(probe.json && probe.json.success && probe.json.obj && probe.json.obj.loginStatus === 1)) {
      notify("顺丰签到失败", "凭证已失效：进顺丰小程序「我的 → 积分」重新抓一次。");
      $done();
      return;
    }

    // 签到通道一
    const st = await mcsPost(cred, "memberNonactivity~integralSignV2Service", "getTodaySign", {});
    const stObj = (st.json && st.json.obj) || {};
    if (stObj.signed === true) {
      lines.push("今日已签到（连续 " + (stObj.dayCount || 0) + " 天）");
    } else {
      const r = await mcsPost(cred, "memberNonactivity~integralSignV2Service", "sign", {});
      const j = r.json || {};
      if (j.errorCode === "3400002" || /已签到/.test(j.errorMessage || "")) {
        lines.push("今日已签到");
      } else if (j.success) {
        const o = j.obj || {};
        const award = o.award || {};
        const name = award.giftBagName || ((award.productDTOList || [])[0] || {}).productName || "";
        lines.push("签到成功" + (name ? "：" + name : "") + "（连续 " + (o.dayCount || 0) + " 天）");
      } else {
        lines.push("签到失败：" + errText(r));
      }
    }

    // 签到通道二：礼包
    await sleep(500);
    const as = await mcsPost(cred, "memberNonactivity~integralTaskSignPlusService", "automaticSignFetchPackage", {
      comeFrom: "vioin",
      channelFrom: "WEIXIN",
    });
    const asObj = (as.json && as.json.obj) || {};
    if (as.json && as.json.success === true && asObj.hasFinishSign !== 1) {
      const names = (asObj.integralTaskSignPackageVOList || []).map(function (p) { return p.packetName; }).filter(Boolean);
      if (names.length) lines.push("签到礼包：" + names.join("、"));
    }

    // 积分任务
    if (OPT.doTasks) {
      const res = await runTasks(cred, lines);
      if (res.expired) lines.push("任务执行中凭证失效，请重新抓取");
    }

    const point = await queryPoint(cred);
    if (point != null) lines.push("当前积分 " + point);

    notify("顺丰签到", lines.join("\n"));
  } catch (e) {
    notify("顺丰签到失败", "脚本异常：" + (e && e.message ? e.message : e));
  }
  $done();
}

if (MODE === "capture") {
  capture();
} else {
  main();
}
