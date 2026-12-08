/*
【塔斯汀签到】

【使用说明】
开启 MitM 后打开小程序，脚本自动获取 user-token 并保存，之后定时签到。

【Loon】
-----------------
[Script]
http-request https:\/\/sss-web\.tastientech\.com tag=塔斯汀获取Token, script-path=https://example.com/tastien-checkin.loon.js, requires-body=false
cron "10 0 * * *" script-path=https://example.com/tastien-checkin.loon.js, tag=塔斯汀签到

[MITM]
hostname = sss-web.tastientech.com
-----------------
*/

const $ = new API("tastien", true);
$.token = getTokenVar();

!(async () => {
  if (typeof $request != "undefined") {
    getToken();
    return;
  }
  if ($.token) {
    await checkin();
  } else {
    $.notify("塔斯汀", "", "❌ 请先开启 MitM 打开小程序获取 user-token");
  }
})()
  .catch((err) => {
    $.notify("塔斯汀", "❌ 签到错误", err.message);
  })
  .finally(() => $.done());

function getTokenVar() {
  // 写法一：变量键直接就是 tastien_user_token，值是纯字符串
  let token = $.read("tastien_user_token");

  // 写法二：照 hzh 那样按 JSON 分组存，键 tastien，值 {"tastien_user_token":"sssb-xxx"}
  if (!token) {
    const group = $.read("tastien");
    if (group) {
      try {
        token = JSON.parse(group)["tastien_user_token"] || "";
      } catch (e) {
        token = "";
      }
    }
  }

  return token || "";
}

function getToken() {
  if (
    $request &&
    $request.method != "OPTIONS" &&
    $request.url.indexOf("sss-web.tastientech.com") != -1
  ) {
    const token =
      $request.headers["user-token"] ||
      $request.headers["User-Token"] ||
      $request.headers["User-token"];
    if (!token) return;
    $.token = token;
    $.write(token, "tastien_user_token");
    $.notify("塔斯汀", "", "获取 user-token 成功🎉");
  }
}

async function checkin() {
  const headers = {
    "User-Agent":
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 MicroMessenger/8.0.49 NetType/WIFI Language/zh_CN miniProgram",
    "Content-Type": "application/json",
    version: "3.16.0",
    xweb_xhr: "1",
    "user-token": $.token,
    channel: "1",
    "Accept-Language": "zh-CN,zh;q=0.9",
  };

  const activityId = await getActivityId(headers);
  $.log("活动ID：" + activityId);

  const member = await getMember(headers);
  const signRes = await sign(headers, activityId, member.nickName || "", member.phoneEncrypted || member.phone || "");
  const point = await getPoint(headers);

  if (signRes) {
    $.notify("塔斯汀", "签到成功🎉", `当前积分：${point}`);
  } else {
    $.notify("塔斯汀", "今日已签到🎉", `当前积分：${point}`);
  }
}

async function getActivityId(headers) {
  const list = await request("POST", "/api/minic/shop/intelligence/banner/c/list", headers, {
    shopId: null,
    birthday: "",
    gender: 1,
    nickName: "",
    phone: "",
  });
  const item = list.find((item) => item.bannerName.indexOf("签到") != -1 && item.jumpPara);
  if (!item) throw new Error("没有找到签到活动");
  return JSON.parse(item.jumpPara).activityId;
}

async function getMember(headers) {
  return await request("GET", "/api/intelligence/member/getMemberDetail", headers, null);
}

async function getPoint(headers) {
  const res = await request("POST", "/api/wx/point/myPoint", headers, {});
  return res.point;
}

async function sign(headers, activityId, memberName, phone) {
  try {
    await request("POST", "/api/sign/member/signV2", headers, {
      activityId: activityId,
      memberName: memberName,
      phone: phone,
    });
    return true;
  } catch (e) {
    if (/已经签(到|过)|明天再来/.test(e.message)) return false;
    throw e;
  }
}

async function request(method, path, headers, body) {
  const resp = await $.http[method.toLowerCase()]({
    url: "https://sss-web.tastientech.com" + path,
    headers: headers,
    body: body ? JSON.stringify(body) : undefined,
    timeout: 15000,
  });

  if (resp.statusCode != 200) {
    throw new Error("请求失败：HTTP " + resp.statusCode);
  }

  const result = JSON.parse(resp.body);
  if (result.code != 200) {
    throw new Error(result.msg);
  }
  return result.result;
}

/**
 * API
 * @author: Peng-YM / evilbutcher
 */
function API(name, debug) {
  const isLoon = typeof $loon !== "undefined";
  const isSurge = typeof $httpClient !== "undefined" && !isLoon;
  const isNode = typeof require === "function" && !isLoon;

  this.name = name;
  this.debug = debug;
  this.token = "";

  this.log = (msg) => {
    if (this.debug) console.log(`[${this.name}] LOG: ${this.stringify(msg)}`);
  };

  this.read = (key) => {
    if (isLoon || isSurge) return $persistentStore.read(key);
    return "";
  };

  this.write = (value, key) => {
    if (isLoon || isSurge) return $persistentStore.write(value, key);
    return false;
  };

  this.notify = (title, subtitle, content) => {
    if (isLoon || isSurge) $notification.post(title, subtitle || "", content || "");
    else console.log(`${title}\n${subtitle}\n${content}\n`);
  };

  this.done = () => {
    if (isLoon || isSurge) $done();
  };

  this.stringify = (obj) => {
    if (typeof obj === "string") return obj;
    try {
      return JSON.stringify(obj, null, 2);
    } catch (e) {
      return String(obj);
    }
  };

  const http = {};

  ["get", "post"].forEach((method) => {
    http[method] = (options) => {
      return new Promise((resolve, reject) => {
        if (isNode) {
          reject(new Error("Node 环境不支持，请用 tastien-checkin.js"));
          return;
        }
        $httpClient[method](options, (error, response, body) => {
          if (error) {
            reject(new Error(error));
          } else {
            resolve({
              statusCode: response.status || response.statusCode,
              headers: response.headers,
              body: body,
            });
          }
        });
      });
    };
  });

  this.http = http;
}
