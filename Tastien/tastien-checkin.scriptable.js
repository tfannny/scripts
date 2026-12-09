/*
【塔斯汀签到 · Scriptable】

用法：
1. 复制本脚本到 Scriptable 新建脚本；
2. 首次运行：先把 user-token 复制到剪贴板再运行（自动读取），
   或在弹出的输入框里粘贴，保存后写入 Keychain；
3. 之后直接运行即可，token 从 Keychain 读；
4. 定时跑：快捷指令 → 自动化 → 每天 00:10 → 运行脚本（Scriptable）。

外部传参（优先级从高到低）：
  1. 快捷指令「运行脚本」的输入       → args.plainTexts[0] / args.shortcutParameter
  2. URL scheme 查询参数             → scriptable:///run/塔斯汀签到?token=xxx
  3. 配置文件（最接近环境变量）       → Documents/tastien-checkin.json  {"token":"xxx"}
     · 写入：scriptable:///run/塔斯汀签到?action=save&token=xxx
     · 查看：?action=show   清除：?action=clear
  4. Keychain
  5. 剪贴板
  6. 弹窗输入
*/

const KEY = "tastien_user_token";
// false = 存 App 沙盒（默认，无需 iCloud）
// true  = 存 iCloud Drive/Scriptable，可在「文件」App 或 Mac 访达里直接查看/编辑
const USE_ICLOUD = false;

// 默认全程不弹窗：结果走通知 + 快捷指令输出 + 控制台
// 想手动看弹窗：在手动运行时加 ?alert=1（自动化里永远不弹）
const SHOW_ALERT = false;
const CONFIG_NAME = "tastien-checkin.json";
const LAST_RUN_NAME = "tastien-last-run.json";
const BASE = "https://sss-web.tastientech.com";
const API_VERSION = "3.16.0";
const ALREADY_SIGNED = /已经签(到|过)|明天再来/;
const UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49 NetType/WIFI Language/zh_CN miniProgram";

const params = (args.queryParameters || {});
const uiMode = SHOW_ALERT || String(params.alert || "") === "1";
const action = (params.action || "").toLowerCase();

if (action === "save") {
  const input =
    normalizeToken(params.token || "") ||
    normalizeToken((args.plainTexts && args.plainTexts[0]) || "");
  if (!input) {
    await finish("没给 token：用 ?action=save&token=xxx");
  } else {
    const ok = writeConfigToken(input);
    Keychain.set(KEY, input);
    await finish(ok ? "已写入配置文件和 Keychain：" + mask(input) : "配置文件写入失败，已存 Keychain：" + mask(input), true);
  }
} else if (action === "notify-test") {
  const stamp = new Date();
  const pad = (n) => (n < 10 ? "0" + n : "" + n);
  const msg = "测试通知 " + pad(stamp.getHours()) + ":" + pad(stamp.getMinutes()) + ":" + pad(stamp.getSeconds());
  await notify(msg);
  await finish("已尝试发送通知：" + msg + "\n收不到就去 iOS 设置 → Scriptable → 通知 打开", true);
} else if (action === "last") {
  await finish(readLastRun(), true);
} else if (action === "show") {
  const fileToken = readConfigToken();
  const kcToken = Keychain.contains(KEY) ? Keychain.get(KEY) : "";
  const lines = [
    "配置文件：" + (fileToken ? mask(fileToken) : "无"),
    "Keychain：" + (kcToken ? mask(kcToken) : "无"),
  ];
  await finish(lines.join("\n"), true);
} else if (action === "path") {
  const path = configPath();
  let exists = false;
  try {
    exists = fileManager().fileExists(path);
  } catch (e) {
    exists = false;
  }
  await finish(path + "\n文件存在：" + (exists ? "是" : "否"), true);
} else if (action === "raw") {
  const path = configPath();
  const fm = fileManager();
  const text = fm.fileExists(path) ? fm.readString(path) : "文件还不存在，先 ?action=save&token=xxx";
  console.log("配置文件内容：\n" + text);
  if (uiMode && fm.fileExists(path) && !config.runsInShortcut) {
    try {
      QuickLook.present(fm.readString(path));
    } catch (e) {
      // QuickLook 不可用就算了
    }
  }
  await finish(text, true);
} else if (action === "clear") {
  Keychain.remove(KEY);
  removeConfig();
  await finish("已清除配置文件和 Keychain", true);
} else {
  const token = await resolveToken();
  if (!token) {
    await finish("没有 token，已取消");
  } else {
    try {
      await finish(await checkin(token));
    } catch (e) {
      await finish("❌ " + ((e && e.message) || String(e)));
    }
  }
}

// Scriptable 没有 setTimeout，退化成忙等（仅重试时用，毫秒级可接受）
function sleep(ms) {
  if (typeof setTimeout === "function") {
    return new Promise((r) => setTimeout(r, ms));
  }
  const end = Date.now() + ms;
  while (Date.now() < end) {
    // busy wait
  }
  return Promise.resolve();
}

// 容忍快捷指令传文本、JSON 文本或字典三种形式
function normalizeToken(value) {
  let v = String(value === undefined || value === null ? "" : value).trim();
  if (!v) return "";
  if (v.charAt(0) === "{") {
    try {
      const obj = JSON.parse(v);
      v = String(obj.token || obj["user-token"] || "").trim();
    } catch (e) {
      return "";
    }
  }
  if (!v || /[\s{}"']/.test(v)) return "";
  return v;
}

function mask(token) {
  if (!token || token.length <= 12) return token || "";
  return token.slice(0, 10) + "…" + token.slice(-6);
}

async function resolveToken() {
  // 1) 快捷指令输入（文本或字典参数）
  let fromArgs = "";
  const sc = args.shortcutParameter;
  if (typeof sc === "string") {
    fromArgs = normalizeToken(sc);
  } else if (sc && typeof sc === "object") {
    fromArgs = normalizeToken(sc.token || sc["user-token"] || "");
  }
  if (!fromArgs) fromArgs = normalizeToken((args.plainTexts && args.plainTexts[0]) || "");
  if (!fromArgs) fromArgs = normalizeToken(params.token || "");

  if (fromArgs) {
    Keychain.set(KEY, fromArgs);
    return fromArgs;
  }

  // 2) 配置文件（Documents/tastien-checkin.json）
  const fromFile = readConfigToken();
  if (fromFile) return fromFile;

  if (Keychain.contains(KEY)) {
    const saved = (Keychain.get(KEY) || "").trim();
    if (saved) return saved;
  }

  const clip = (Pasteboard.paste() || "").trim();
  if (/^[A-Za-z0-9_-]{16,}$/.test(clip)) {
    Keychain.set(KEY, clip);
    return clip;
  }

  if (config.runsInShortcut) return ""; // 自动化里绝不弹输入框

  const alert = new Alert();
  alert.title = "塔斯汀签到";
  alert.message = "粘贴 user-token（小程序抓包里 sss-web.tastientech.com 请求头）";
  if (clip) alert.addTextField("user-token", clip);
  else alert.addTextField("user-token", "");
  alert.addAction("保存并签到");
  alert.addCancelAction("取消");
  const index = await alert.presentAlert();
  if (index === -1) return "";

  const input = (alert.textFieldValue(0) || "").trim();
  if (input) Keychain.set(KEY, input);
  return input;
}

async function checkin(token) {
  const activityId = await getActivityId(token);
  const member = await getMember(token);
  const nick = (member && member.nickName) || "未知会员";
  const phone = (member && (member.phoneEncrypted || member.phone)) || "";

  const signed = await sign(token, activityId, nick === "未知会员" ? "" : nick, phone);
  const point = await getPoint(token);

  return signed
    ? `${nick} 签到成功🎉 当前积分：${point}`
    : `${nick} 今日已签到 当前积分：${point}`;
}

async function getActivityId(token) {
  const list = await request("POST", "/api/minic/shop/intelligence/banner/c/list", token, {
    shopId: null,
    birthday: "",
    gender: 1,
    nickName: "",
    phone: "",
  });

  const item = (list || []).find((b) => b.bannerName && b.bannerName.indexOf("签到") !== -1 && b.jumpPara);
  if (!item) throw new Error("没有找到签到活动");
  return JSON.parse(item.jumpPara).activityId;
}

function getMember(token) {
  return request("GET", "/api/intelligence/member/getMemberDetail", token, undefined);
}

async function getPoint(token) {
  const res = await request("POST", "/api/wx/point/myPoint", token, {});
  return res.point;
}

async function sign(token, activityId, memberName, phone) {
  try {
    await request("POST", "/api/sign/member/signV2", token, {
      activityId: activityId,
      memberName: memberName,
      phone: phone,
    });
    return true;
  } catch (e) {
    if (ALREADY_SIGNED.test(e.message)) return false;
    throw e;
  }
}

async function request(method, path, token, body, retries = 2) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await requestOnce(method, path, token, body);
    } catch (e) {
      const msg = (e && e.message) || "";
      const retryable = /过于频繁|timeout|网络|Network|连接/.test(msg);
      if (!retryable || attempt >= retries) throw e;
      await sleep(2500 * attempt);
    }
  }
}

async function requestOnce(method, path, token, body) {
  const req = new Request(BASE + path);
  req.method = method;
  req.timeoutInterval = 20;
  req.headers = {
    "User-Agent": UA,
    "Content-Type": "application/json",
    version: API_VERSION,
    xweb_xhr: "1",
    "user-token": token,
    channel: "1",
    "Accept-Language": "zh-CN,zh;q=0.9",
  };
  if (body !== undefined) req.body = JSON.stringify(body);

  let json;
  try {
    json = await req.loadJSON();
  } catch (e) {
    const status = req.response ? req.response.statusCode : 0;
    throw new Error("请求失败：HTTP " + status);
  }

  if (json.code !== 200) {
    if (json.code === 401 || /登录已过期/.test(json.msg || "")) {
      throw new Error(json.msg + "（token 已失效，请重新获取）");
    }
    throw new Error(json.msg);
  }

  return json.result;
}

function fileManager() {
  return USE_ICLOUD ? FileManager.iCloud() : FileManager.local();
}

function configPath() {
  const fm = fileManager();
  return fm.joinPath(fm.documentsDirectory(), CONFIG_NAME);
}

function readConfigToken() {
  try {
    const fm = fileManager();
    const path = configPath();
    if (!fm.fileExists(path)) return "";
    const obj = JSON.parse(fm.readString(path));
    return String(obj.token || obj["user-token"] || "").trim();
  } catch (e) {
    return "";
  }
}

function writeConfigToken(token) {
  try {
    const fm = fileManager();
    fm.writeString(configPath(), JSON.stringify({ token: token }, null, 2));
    return true;
  } catch (e) {
    return false;
  }
}

function removeConfig() {
  try {
    const fm = fileManager();
    const path = configPath();
    if (fm.fileExists(path)) fm.remove(path);
  } catch (e) {
    // 忽略
  }
}

async function finish(text, noSave) {
  console.log("塔斯汀：" + text);

  // 1) 快捷指令输出（非阻塞，后续动作可以读取）
  Script.setShortcutOutput(text);

  // 2) 系统通知（非阻塞横幅）
  await notify(text);

  // 3) 落一份上次结果，App 内可用 ?action=last 查看（只记真实签到结果）
  if (!noSave) saveLastRun(text);

  // 4) 只有显式 ?alert=1 且手动运行时才阻塞式弹窗
  if (uiMode && !config.runsInShortcut) {
    const alert = new Alert();
    alert.title = "塔斯汀签到";
    alert.message = text;
    alert.addAction("好");
    await alert.presentAlert();
  }
}

async function notify(text) {
  try {
    const n = new Notification();
    n.title = "塔斯汀签到";
    n.body = text;
    n.openURL = "scriptable:///run/" + encodeURIComponent(Script.name());
    await n.schedule();
  } catch (e) {
    // 没有通知权限时会走到这里，结果仍可从 ?action=last 或控制台看到
    console.log("通知发送失败（检查 iOS 设置 → Scriptable → 通知）：" + ((e && e.message) || e));
  }
}

function lastRunPath() {
  const fm = fileManager();
  return fm.joinPath(fm.documentsDirectory(), LAST_RUN_NAME);
}

function saveLastRun(text) {
  try {
    const fm = fileManager();
    fm.writeString(lastRunPath(), JSON.stringify({ time: new Date().toISOString(), text: text }));
  } catch (e) {
    // 写不进去不影响主流程
  }
}

function readLastRun() {
  try {
    const fm = fileManager();
    const path = lastRunPath();
    if (!fm.fileExists(path)) return "还没有运行记录";
    const obj = JSON.parse(fm.readString(path));
    const t = obj.time ? new Date(obj.time) : new Date();
    const pad = (n) => (n < 10 ? "0" + n : "" + n);
    return pad(t.getMonth() + 1) + "-" + pad(t.getDate()) + " " + pad(t.getHours()) + ":" + pad(t.getMinutes()) + "\n" + obj.text;
  } catch (e) {
    return "读取上次结果失败";
  }
}
