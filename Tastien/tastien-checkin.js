/**
 * name: 塔斯汀签到
 * cron: 10 0 * * *
 * 环境变量：TST_TOKEN = user-token
 */
const envName = "塔斯汀签到"
const envTokenName = "TST_TOKEN"
const envToken = process.env[envTokenName];

const version = "3.16.0";

// 业务码异常：保留 code/msg，便于上层区分“已签到”这类非故障态
class BizError extends Error {
    constructor(code, msg) {
        super(`请求失败：${msg}`);
        this.name = 'BizError';
        this.code = code;
        this.bizMsg = msg || '';
    }
}

// “今天已经签过到了”属于正常业务态，不作为失败
const ALREADY_SIGNED_RE = /已经签(到|过)|明天再来/;

const sleep = ms => new Promise(r => setTimeout(r, ms));

class Api{

    constructor(token) {
        this.token = token;
    }

    async request(url, options) {
        return this._requestWithRetry(url, options);
    }

    async _requestWithRetry(url, options, retries = 3) {
        let lastErr;
        for (let attempt = 1; attempt <= retries; attempt++) {
            try {
                return await this._requestOnce(url, options);
            } catch (e) {
                lastErr = e;
                // 业务码异常不重试，只重试网络/超时类错误
                if (e instanceof BizError) throw e;
                if (attempt < retries) {
                    console.log(`请求异常，第 ${attempt} 次重试：${e.message}`);
                    await sleep(1000 * attempt);
                }
            }
        }
        throw lastErr;
    }

    async _requestOnce(url, options = {}) {
        const defaultOptions = {
            method: 'POST',
            ...options,
            signal: AbortSignal.timeout(20000),
            headers: {
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36 MicroMessenger/7.0.20.1781(0x6700143B) NetType/WIFI MiniProgramEnv/Windows WindowsWechat/WMPF WindowsWechat(0x63090a13) UnifiedPCWindowsWechat(0xf254032b) XWEB/13655',
                'Content-Type': 'application/json',
                'version': version,
                'xweb_xhr': '1',
                'user-token': this.token,
                'channel': '1',
                'Sec-Fetch-Site': 'cross-site',
                'Sec-Fetch-Mode': 'cors',
                'Sec-Fetch-Dest': 'empty',
                'Accept-Language': 'zh-CN,zh;q=0.9',
                ...(options.headers || {}),
            },
        };

        return fetch(url, defaultOptions)
            .then(async res => {
                if (res.status !== 200) {
                    const raw = await res.text();
                    let msg = raw;
                    try { msg = JSON.parse(raw).msg || raw; } catch (e) { /* 保留原文 */ }
                    // 4xx 属确定性失败（如 401 token 失效），不重试；5xx 交给重试
                    if (res.status >= 400 && res.status < 500) {
                        throw new BizError(res.status, `${msg}（HTTP ${res.status}）`);
                    }
                    throw new Error(`请求失败：${res.status}\n响应内容：${raw}`);
                }
                return res;
            })
            .then(res => res.json())
            .then(result => {
                if (result.code !== 200) {
                    throw new BizError(result.code, result.msg);
                }
                return result.result;
            })
    }

    // 获取签到activeid
    async getSignActivityId() {

        const data = JSON.stringify({
            "shopId": null,
            "birthday": "",
            "gender": 1,
            "nickName": "",
            "phone": ""
        });

        const list = await this.request('https://sss-web.tastientech.com/api/minic/shop/intelligence/banner/c/list', {
            body: data,
            method: 'POST'
        });

        const item = list.find(item => {
            return item.bannerName && item.bannerName.includes("签到") && item.jumpPara
        })

        if (!item) {
            throw new Error("没有找到签到活动");
        }

        const jumpPara = JSON.parse(item.jumpPara);

        return jumpPara.activityId;
    }

    async getMyPoint() {
        return this.request('https://sss-web.tastientech.com/api/wx/point/myPoint', {
            method: 'POST',
            body: JSON.stringify({})
        }).then(result => result.point)
    }

    async getMemberDetail() {
        return this.request('https://sss-web.tastientech.com/api/intelligence/member/getMemberDetail', {
            method: 'GET',
        })
    }

    async sign(activityId, memberName, phone) {
        try {
            return await this.request('https://sss-web.tastientech.com/api/sign/member/signV2', {
                method: 'POST',
                body: JSON.stringify({
                    "activityId": activityId,
                    "memberName": memberName,
                    "phone": phone,
                })
            })
        } catch (e) {
            // 已签到不是故障：标记后由上层当成功处理
            if (e instanceof BizError && ALREADY_SIGNED_RE.test(e.bizMsg)) {
                return { alreadySigned: true, msg: e.bizMsg };
            }
            throw e;
        }
    }

}

async function run(handler){
    // 分割token，支持 @ 或换行分隔，忽略空项
    const tokens = envToken.split(/[@\n,，]+/).map(t => t.trim()).filter(Boolean);

    console.log("=====共获取到 " + (tokens.length) + "个账号=====");

    for (let i = 0; i < tokens.length; i++) {
        console.log("=====开始执行第 " + (i + 1) + "个账号=====");
        const token = tokens[i].trim();
        try {
            let message = await handler(token);
            console.log("执行成功✅", message);
            if (typeof QLAPI !== 'undefined') {
                QLAPI.systemNotify({
                    "title": `${envName}执行成功`,
                    "content": `第${i + 1}个账号，${message}`
                })
            }
        } catch (e) {
            console.error("执行失败❌", e)
            if (typeof QLAPI !== 'undefined') {
                QLAPI.systemNotify({"title": `${envName}执行失败`, "content": e.message})
            }
        }

        console.log("=====结束执行第 " + (i + 1) + "个账号=====");
    }
}

async function main() {
    if (!envToken){
        console.error(`请设置环境变量${envTokenName}`);
        return;
    }

    await run(async (token) => {
        const api = new Api(token)
        const activityId = await api.getSignActivityId();
        console.log("获取签到活动ID：", activityId);

        const memberInfo = await api.getMemberDetail();
        // getMemberDetail 的 phone 是脱敏值，phoneEncrypted 才是明文，优先用后者
        const phone = memberInfo.phoneEncrypted || memberInfo.phone || '';

        const signResult = await api.sign(activityId, memberInfo.nickName || '', phone);

        const point = await api.getMyPoint();

        if (signResult && signResult.alreadySigned) {
            return `今日已签到（跳过），当前积分：${point}`;
        }
        return "签到成功，当前积分：" + point;
    })
}

main()
