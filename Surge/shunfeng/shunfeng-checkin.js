// 顺丰速运签到（Surge）
// 微信小程序「顺丰速运+」每日签到 + 积分任务：
// 1. 获取凭证：打开小程序进「我的 → 积分」时，从 mcs-mimp-web.sf-express.com 请求
//    保存 sessionId 等 Cookie，从 ucmp.sf-express.com 请求保存 suuid（查积分用），可关。
// 2. 每日签到：两条独立签到通道都走（integralSignV2Service/sign +
//    integralTaskSignPlusService/automaticSignFetchPackage 礼包）。
// 3. 积分任务：扫 channelType 1-4 全部任务，未完成的逐个 finishTask 上报 +
//    fetchIntegral 领分；需真实寄件/下单/消耗积分的任务默认跳过，
//    参数「尝试全部任务」打开则全部尝试（服务端会拒绝未真实完成的）。
// 接口与任务策略参考社区青龙脚本 yang7758258/ohhh_QL-Script 的 sf_qinglong.js（作者 Mist）。
// 凭证只保存在 Surge 本地 persistentStore，只发送给 sf-express.com 域名。

const STORE_KEY = "shunfeng_checkin_credential";
const MCS_HOST = "https://mcs-mimp-web.sf-express.com";
const UCM_HOST = "https://ucmp.sf-express.com";
const DEVICE_ID = "4fb7848b-4464-b178";
const WX_UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49 NetType/WIFI Language/zh_CN miniProgram/wxd4185d00bf7e08ac";

// argument 形如 "cron|顺丰|true|false" / "capture|顺丰|true|false"
const ARGS = (typeof $argument !== "undefined" && $argument ? String($argument) : "").split("|");
const MODE = ARGS[0] || "";
const OPT = {
  doTasks: ARGS[2] !== "false",
  tryAll: ARGS[3] === "true",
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
    $httpClient.post({ url: url, headers: headers, body: JSON.stringify(body || {}) }, function (error, response, data) {
      let json = null;
      try { json = JSON.parse(data || ""); } catch (e) {}
      resolve({ error: error, status: response && response.status, json: json });
    });
  });
}

function get(url, headers) {
  return new Promise(function (resolve) {
    $httpClient.get({ url: url, headers: headers }, function (error, response, data) {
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

    let cred = {};
    try { cred = JSON.parse($persistentStore.read(STORE_KEY) || "{}"); } catch (e) {}
    const before = JSON.stringify(cred);

    const cookie = lower["cookie"] || "";
    cookie.split(";").forEach(function (pair) {
      const i = pair.indexOf("=");
      if (i === -1) return;
      const k = pair.slice(0, i).trim();
      const v = pair.slice(i + 1).trim();
      if (["sessionId", "JSESSIONID", "_login_mobile_", "_login_user_id_"].indexOf(k) !== -1 && v) cred[k] = v;
    });
    if (lower["suuid"]) cred.suuid = lower["suuid"];
    const reqUrl = $request.url || "";
    if (reqUrl.indexOf("shareGiftReceiveRedirect") !== -1) cred.loginUrl = reqUrl;
    if (lower["deviceid"]) cred.deviceid = lower["deviceid"];

    const oldSession = JSON.parse(before || "{}").sessionId || JSON.parse(before || "{}").JSESSIONID || "";
    const newSession = cred.sessionId || cred.JSESSIONID || "";
    if (newSession && newSession !== oldSession) {
      // sessionId 变化（首次抓到或过期后重新抓到）时通知，10 分钟内只通知一次防刷屏
      const now = Date.now();
      if (!cred._notifiedAt || now - cred._notifiedAt > 10 * 60 * 1000) {
        cred._notifiedAt = now;
        notify("顺丰获取凭证", oldSession ? "凭证已更新，签到和保活会用新凭证。" : "凭证已抓齐。可以把模块参数「开启获取凭证」改成 # 关掉抓取，签到照常。");
      }
    }
    const after = JSON.stringify(cred);
    if (after !== before && (cred.sessionId || cred.JSESSIONID || cred.suuid)) {
      $persistentStore.write(after, STORE_KEY);
    }
  } catch (e) {}
  $done({});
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

// 用长效登录链接（shareGiftReceiveRedirect，含 refresh_token）换新 session
function refreshSession(cred) {
  return new Promise(function (resolve) {
    if (!cred.loginUrl) return resolve(false);
    $httpClient.get({ url: cred.loginUrl, headers: { "User-Agent": WX_UA } }, function (error, response) {
      if (error || !response) return resolve(false);
      const sc = (response.headers && (response.headers["Set-Cookie"] || response.headers["set-cookie"])) || "";
      let got = false;
      String(sc).split(/,(?=[^;]+?=)/).forEach(function (part) {
        const m = part.match(/(sessionId|JSESSIONID|_login_mobile_|_login_user_id_)=([^;]+)/);
        if (m && m[2]) { cred[m[1]] = m[2].trim(); got = true; }
      });
      if (got) {
        cred._refreshedAt = Date.now();
        $persistentStore.write(JSON.stringify(cred), STORE_KEY);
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
  if (!cred.sessionId && !cred.JSESSIONID) {
    notify("顺丰签到失败", "还没抓到凭证：模块参数「开启获取凭证」保持「顺丰」，打开微信小程序「顺丰速运+」进「我的 → 积分」停几秒，收到「已保存签到凭证」后再试。");
    $done({});
    return;
  }

  const lines = [];
  try {
    if (cred.loginUrl) await refreshSession(cred);
    let probe = await post(MCS_HOST + "/mcs-mimp/ifLogin", mcsHeaders(cred), {});
    if (probe.error) { await sleep(5000); probe = await post(MCS_HOST + "/mcs-mimp/ifLogin", mcsHeaders(cred), {}); }
    if (probe.error) {
      notify("顺丰签到失败", "网络请求失败（" + probe.error + "），不是凭证问题，稍后手动运行脚本重试。");
      $done({});
      return;
    }
    if (isExpired(probe) || !(probe.json && probe.json.success && probe.json.obj && probe.json.obj.loginStatus === 1)) {
      if (await refreshSession(cred)) {
        probe = await post(MCS_HOST + "/mcs-mimp/ifLogin", mcsHeaders(cred), {});
      }
    }
    if (isExpired(probe) || !(probe.json && probe.json.success && probe.json.obj && probe.json.obj.loginStatus === 1)) {
      notify("顺丰签到失败", "凭证已失效：把「开启获取凭证」改回「顺丰」，打开顺丰小程序进「我的 → 积分」重新抓一次。");
      $done({});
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
  $done({});
}

// ---------- 凭证保活 ----------
// sessionId 是滑动过期：长时间不活动就失效。每小时探活续期：ifLogin + 一个
// 业务接口（getTodaySign）双保险，纯探活可能不刷新服务端活跃时间。
// 全程静默不通知：失效基本发生在夜里，通知也没用，等早上签到结果统一报。
async function keepalive() {
  log("保活探活开始");
  let cred = {};
  try { cred = JSON.parse($persistentStore.read(STORE_KEY) || "{}"); } catch (e) {}
  if (cred.sessionId || cred.JSESSIONID) {
    try {
      const probe = await post(MCS_HOST + "/mcs-mimp/ifLogin", mcsHeaders(cred), {});
      const expired = isExpired(probe) || (probe.json && probe.json.success && probe.json.obj && probe.json.obj.loginStatus !== 1);
      if (expired) {
        log("凭证已失效，尝试用登录链接换新 session");
        if (await refreshSession(cred)) {
          const p2 = await post(MCS_HOST + "/mcs-mimp/ifLogin", mcsHeaders(cred), {});
          log(isExpired(p2) ? "换新后仍失效，需进小程序积分页重抓" : "换新 session 成功，保活恢复");
        } else log("没有登录链接或换新失败，需进小程序积分页重抓");
      }
      else if (probe.error) log("保活失败：网络错误 " + probe.error);
      if (!expired && !probe.error) {
        await mcsPost(cred, "memberNonactivity~integralSignV2Service", "getTodaySign", {});
        cred._lastKeepalive = Date.now();
        log("保活成功，凭证有效");
        $persistentStore.write(JSON.stringify(cred), STORE_KEY);
      }
    } catch (e) {}
  }
  $done({});
}

if (MODE === "capture") {
  capture();
} else if (MODE === "keepalive") {
  keepalive();
} else {
  main();
}
