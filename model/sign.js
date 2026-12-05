import puppeteer from '../../../lib/puppeteer/puppeteer.js'
import common from '../../../lib/common/common.js'
import cfg from '../../../lib/config/config.js'
import MysApi from './mys/mysApi.js'
import base from './base.js'
import moment from 'moment'
import Cfg from './Cfg.js'
import _ from 'lodash'
import User from './user.js'
import { trackGeetest } from './GeetestStats.js'
import { sendSignTaskNotice } from './SignTaskNotice.js'

let signing = false
/** 请求中止当前签到任务 */
let abortSign = false
let finishTime
let Nosign = 0
export default class MysSign extends base {
    constructor(e) {
        super(e)
        this.model = 'MysSign'
        /** 本轮任务中每个账号的ck刷新结果，key为 skid(ltuid_qq)，按账号隔离，避免多用户/多账号串号 */
        this.refreshed = new Map()
    }

    static async sign(e) {
        let mysSign = new MysSign(e)

        let { cks, uids } = await Cfg.getcks(false, e.user_id)

        if (_.every(cks, _.isEmpty)) return e.reply(['无法签到，请发送【#ck帮助】查看配置教程\n或尝试【#刷新ck】', segment.button([
            { text: '#ck帮助', callback: '#ck帮助' },
            { text: '#sk帮助', callback: '#sk帮助' }
        ],[
            { text: '#扫码登录', callback: '#扫码登录' },
            { text: '#刷新ck', callback: '#刷新ck' }
        ])], false, { at: true })

        if (signing) return e.reply(`\n当前签到剩余【${Nosign}】个\n预计【${finishTime}】完成`, false, { at: true, recallMsg: mysSign.set.recall })

        e.reply(`签到中...`, false, { at: true, recallMsg: mysSign.set.recall })

        return await mysSign.signWithImage(cks, uids)
    }

    async signWithImage(cks, uids) {
        let gameList = []
        let totalSignCount = 0

        for (let g of this.set.game) {
            let name = g == 'pet' ? '星布谷地' : g == 'wd' ? '未定事件簿' : g == 'bh2' ? '崩坏学园2' : g == 'bh3' ? '崩坏三' : g == 'zzz' ? '绝区零' : g == 'sr' ? '崩坏：星穹铁道' : '原神'
            let gameData = {
                name,
                results: []
            }

            for (let i = 0; i < uids[g].length; i++) {
                this.ckNum = Number(i) + 1
                if (i >= 1) await common.sleep(5000)
                let uid = uids[g][i]; let ck = cks[g][uid]; let retry = 0

                logger.mark(`[${name}签到]QQ: ${this.e.user_id} ${name}UID: ${uid}`)
                let res = await this.doSign(ck, uid, g, name)
                if (res.retcode === -1000)
                    while (res.retcode === -1000 && retry < this.set.retry) {
                        res = await this.doSign(ck, uid, g, name)
                        retry++
                    }

                if (res) {
                    let status = 'failed'
                    let statusText = '签到失败'
                    if (res.is_skip) {
                        status = 'skipped'
                        statusText = '暂不支持'
                    } else if (res.retcode === 0) {
                        if (res.is_sign) {
                            status = 'already'
                            statusText = '今日已签'
                        } else {
                            status = 'success'
                            statusText = '签到成功'
                        }
                    }

                    let icon = ''; let reward = ''; let totalDays = ''
                    let msgParts = res.msg.split('\n')
                    for (let part of msgParts) {
                        if (part.includes('天奖励：')) {
                            let rewardMatch = part.match(/第(\d+)天奖励：(.+)/)
                            if (rewardMatch) {
                                totalDays = rewardMatch[1]
                                reward = rewardMatch[2]
                                icon = res.icon
                            }
                        }
                    }
                    let message = String(res.msg || res.message || '').replace(/\s+/g, ' ').trim()

                    gameData.results.push({
                        uid,
                        status,
                        statusText,
                        icon,
                        reward,
                        totalDays,
                        message
                    })

                    if (res.retcode === 0) {
                        totalSignCount++
                    }
                }
            }

            if (gameData.results.length > 0) {
                gameList.push(gameData)
            }
        }

        // 渲染图片
        let screenData = this.screenData
        screenData.tplFile = `${this._path}/plugins/genshin/resources/MysSign/html/sign/sign.html`
        screenData.pluResPath = `${this._path}/plugins/genshin/resources/MysSign/`
        let data = {
            ...screenData,
            saveId: this.e.user_id,
            quality: 100,
            totalSignCount,
            gameList
        }

        let img = await puppeteer.screenshot('MysSign/sign', data)
        if (img) {
            return this.e.reply(img, false, { at: true })
        } else {
            let textMsg = []
            for (let game of gameList) {
                textMsg.push(`\n${game.name}：`)
                for (let result of game.results) {
                    textMsg.push(`uid:${result.uid}，${result.statusText}\n第${result.totalDays}天奖励：${result.reward}`)
                }
            }
            return this.e.reply(textMsg.join('\n'), false, { at: true })
        }
    }

    async doSign(ck, uid, game, name) {
        if (abortSign) return { retcode: -999, msg: '\n签到任务已中止' }

        this.signed = false
        this.signMsg = ''

        /** 优先使用本轮任务中该账号已刷新成功的ck */
        let usedCk = this.refreshed.get(ck.skid)?.ck || ck.ck
        this.mysApi = new MysApi(uid, usedCk, { device: ck.device_id }, ck.region, ck.game_biz, game)
        this.key = `${game}:Sign:${uid}`

        // 星布谷地自动签到只接受国服官服角色，国际服/异常区服不发起请求
        if (game === 'pet' && !this.isPetCnRole(uid, ck)) {
            return {
                retcode: 100,
                msg: '\n暂不支持该星布谷地区服自动签到（仅支持国服官服）',
                is_skip: true
            }
        }

        this.log = `[${name}uid:${uid}][qq:${_.padEnd(ck.qq, 10, ' ')}]`

        let isSigned = await redis.get(this.key)
        if (isSigned) {
            let reward = await this.getReward(isSigned, game)
            return {
                retcode: 0,
                msg: `\n${name}uid:${uid}，今日已签\n第${isSigned}天奖励：${reward.reward}`,
                icon: reward.icon,
                is_sign: true
            }
        }

        await common.sleep(2000)
        let signInfo = await this.mysApi.getData('sign_info')

        if (!signInfo) return { retcode: -1, msg: '请求异常' }

        /** 若出现未登录情况尝试刷新ck */
        if (signInfo.retcode == -100 || signInfo.message?.includes('登录')) {
            /** 按 skid 刷新ck，刷新结果只在本账号内复用，不再使用事件对象上的ck */
            let refresh = await this.getRefreshedCk(ck, game)
            if (refresh.ok && refresh.ckStr !== usedCk) {
                this.mysApi = new MysApi(uid, refresh.ckStr, { device: ck.device_id }, ck.region, ck.game_biz, game)
                signInfo = await this.mysApi.getData('sign_info') || { retcode: -1, message: '请求异常' }
            }

            if (signInfo.retcode == -100 || signInfo.message?.includes('登录')) {
                logger.error(`[${name}签到失败]${this.log} 绑定cookie已失效(${refresh.reason || '刷新后仍失效'})`)
                if (this.set.Autodelck)
                    await Cfg.delck(ck.ltuid, ck.qq)
                return {
                    retcode: -100,
                    msg: `\n签到失败，绑定cookie已失效\n可【#刷新ck】`,
                    is_invalid: true
                }
            }
        }

        if (Number(signInfo.retcode) !== 0) {
            /** 若本账号本轮已刷新过ck，用它再试一次（旧ck已确认不可用） */
            let fresh = this.refreshed.get(ck.skid)?.ck
            if (fresh && fresh !== usedCk) {
                this.mysApi = new MysApi(uid, fresh, { device: ck.device_id }, ck.region, ck.game_biz, game)
                signInfo = await this.mysApi.getData('sign_info') || { retcode: -1, message: '请求异常' }
            }
            if (Number(signInfo.retcode) !== 0) {
                logger.error(`[${name}签到失败]${this.log} ${signInfo.message || '未知错误'}`)
                return {
                    retcode: signInfo.retcode,
                    msg: `\n签到失败：${signInfo.message || '未知错误'}`
                }
            }
        }

        this.signInfo = signInfo.data

        if (game === 'pet' && !this.isValidPetSignInfo(signInfo, uid)) {
            logger.error(`[${name}签到失败]${this.log} 签到信息与当前角色不匹配`)
            return {
                retcode: 100,
                msg: '\n签到失败：签到信息与当前角色不匹配'
            }
        }

        if (this.signInfo.first_bind || this.signInfo.send_first) {
            logger.error(`[${name}签到失败]${this.log} 首次请先手动签到`)
            return {
                retcode: 100,
                msg: '\n签到失败：首次请先手动签到'
            }
        }

        if (this.signInfo.is_sign) {
            logger.mark(`[${name}今日已签]${this.log} 第${this.ckNum}个`)
            let reward = await this.getReward(this.signInfo.total_sign_day, game)
            this.setCache(this.signInfo.total_sign_day)
            return {
                retcode: 0,
                msg: `\n${name}uid:${uid}，今日已签\n第${this.signInfo.total_sign_day}天奖励：${reward.reward}`,
                icon: reward.icon,
                is_sign: true
            }
        }

        /** 签到 */
        if (game === 'pet') {
            let submission = await this.petSign(name)
            if (submission.status === 'failed') {
                return {
                    retcode: -1000,
                    msg: `\n${name}uid:${uid}，签到失败：${this.signMsg}`
                }
            }

            // POST 成功或结果未知都不能直接记账，必须回读同一角色状态确认
            let confirmed = await this.readPetSignInfo(uid)
            if (!confirmed) {
                return {
                    retcode: -1000,
                    msg: `\n${name}uid:${uid}，签到结果未确认：${this.signMsg || '状态回读失败'}`
                }
            }
            if (!confirmed.is_sign) {
                return {
                    retcode: -1000,
                    msg: `\n${name}uid:${uid}，签到提交后状态未更新`
                }
            }
            this.signInfo = confirmed
            this.signed = submission.status !== 'accepted'
        } else {
            let res = await this.bbsSign(name)
            if (!res) {
                return {
                    retcode: -1000,
                    msg: `\n${name}uid:${uid}，签到失败：${this.signMsg}`,
                }
            }
        }

        let totalSignDay = Number(this.signInfo.total_sign_day)
        if (!Number.isFinite(totalSignDay)) totalSignDay = 0
        if (!this.signed && !this.signInfo.is_sign)
            totalSignDay++

        let tips = '签到成功'

        if (this.signed)
            tips = '今日已签'

        let reward = await this.getReward(totalSignDay, game)

        this.setCache(totalSignDay)

        return {
            retcode: 0,
            msg: `\n${name}uid:${uid}，${tips}\n第${totalSignDay}天奖励：${reward.reward}`,
            icon: reward.icon,
            is_sign: this.signed
        }
    }

    /** 星布谷地自动签到只接受国服官服角色 */
    isPetCnRole(uid, ck) {
        if (!/^[1-9]\d{0,19}$/.test(String(uid))) return false
        if (this.mysApi.server !== 'prod_gf_cn') return false
        if (ck?.game_biz && ck.game_biz !== 'hyg_cn') return false
        return true
    }

    /** 校验响应中的角色身份，防止把其他角色/区服状态当作当前账号 */
    isPetRoleData(data, uid, allowEmptyRegion = false) {
        if (!data || typeof data !== 'object' || Array.isArray(data)) return false
        for (let key of ['uid', 'game_uid', 'role_id']) {
            if (!Object.hasOwn(data, key)) continue
            if (String(data[key]) !== String(uid)) return false
        }
        for (let key of ['region', 'server']) {
            if (!Object.hasOwn(data, key)) continue
            if (data[key] !== 'prod_gf_cn' && !(allowEmptyRegion && data[key] === '')) return false
        }
        if (Object.hasOwn(data, 'game_biz') && data.game_biz !== 'hyg_cn') return false
        if (data.role != null && !this.isPetRoleData(data.role, uid, false)) return false
        return true
    }

    /** 校验星布谷地签到状态响应 */
    isValidPetSignInfo(info, uid) {
        if (!info || Number(info.retcode) !== 0) return false
        let data = info.data
        if (!data || typeof data !== 'object' || Array.isArray(data)) return false
        if (typeof data.is_sign !== 'boolean') return false
        if (data.first_bind !== undefined && typeof data.first_bind !== 'boolean') return false
        if (data.total_sign_day !== undefined) {
            let days = Number(data.total_sign_day)
            if (!Number.isSafeInteger(days) || days < 0 || days > 31) return false
        }
        return this.isPetRoleData(data, uid, true)
    }

    /** 回读星布谷地签到状态；失败时返回 null */
    async readPetSignInfo(uid) {
        let info = await this.mysApi.getData('sign_info')
        if (!this.isValidPetSignInfo(info, uid)) {
            this.signMsg = info?.message || '签到状态校验失败'
            return null
        }
        return info.data
    }

    wholeNumber(value) {
        if (typeof value === 'number' && Number.isSafeInteger(value)) return value
        if (typeof value === 'string' && /^-?\d{1,9}$/.test(value)) return Number(value)
    }

    petProofField(value, max = 2048) {
        return typeof value === 'string' && value.length > 0 && value.length <= max && /^[!-~]+$/.test(value)
    }

    /** 判断星布谷地响应是否仍处于风控/验证码状态 */
    isPetRisk(sign) {
        let data = sign?.data?.gt_result || sign?.data
        if (!data || typeof data !== 'object') return false
        return data.is_risk === true || (this.wholeNumber(data.is_risk) ?? 0) > 0 ||
            this.wholeNumber(data.risk_code) === 375 || this.wholeNumber(data.success) === 1
    }

    /** 提取 Geetest v4 挑战 */
    getPetChallenge(sign) {
        let data = sign?.data?.gt_result || sign?.data
        if (!data || typeof data !== 'object' || Array.isArray(data)) return null
        for (let value of [data.captchaVersion, data.captcha_version, data.version, data.gt_version]) {
            if (value === undefined || value === '') continue
            if (![4, '4', 'v4'].includes(value)) return null
        }
        let details = data.geetest_v4 || data.v4_info
        if (!details || typeof details !== 'object' || !this.petProofField(details.captcha_id, 256)) return null
        let riskType = details.risk_type
        if (riskType !== undefined && riskType !== '' && !this.petProofField(riskType, 8192)) return null
        return {
            captchaVersion: 4,
            captchaId: details.captcha_id,
            ...(this.petProofField(riskType, 8192) && { riskType })
        }
    }

    /** 严格校验打码平台返回的 Geetest v4 证明 */
    normalizePetProof(raw, challenge) {
        let data = raw?.data || raw
        if (!data || typeof data !== 'object' || Array.isArray(data)) return null
        let captchaId = data.captchaId ?? data.captcha_id
        let lotNumber = data.lotNumber ?? data.lot_number
        let captchaOutput = data.captchaOutput ?? data.captcha_output
        let passToken = data.passToken ?? data.pass_token
        let genTime = data.genTime ?? data.gen_time
        if (typeof genTime === 'number' && Number.isSafeInteger(genTime)) genTime = String(genTime)
        if (captchaId !== challenge.captchaId || !this.petProofField(lotNumber) ||
            !this.petProofField(captchaOutput) || !this.petProofField(passToken) ||
            typeof genTime !== 'string' || !/^\d{1,32}$/.test(genTime)) return null
        return { captchaVersion: 4, captchaId, lotNumber, captchaOutput, passToken, genTime }
    }

    /** 使用现有打码配置识别 Geetest v4 */
    async solvePetCaptcha(challenge, api) {
        let vall = new MysApi(this.mysApi.uid, this.mysApi.cookie, { log: false }, '', '', 'all')

        // 自建 test_nine 统一入口：GET version=4&captcha_id，可选 risk_type
        if (Number(api.type) === 0) {
            if (!api.api) {
                this.signMsg = 'test_nine打码地址未配置'
                logger.mark(`[星布谷地签到失败]${this.log}：${this.signMsg}`)
                return null
            }
            let result = await vall.getData('test_nineV4', challenge)
            let proof = this.normalizePetProof(result, challenge)
            if (!proof) {
                this.signMsg = result?.detail || result?.msg || 'test_nine返回的v4验证码无效'
                logger.mark(`[星布谷地签到失败]${this.log}：${this.signMsg}`)
                return null
            }
            return proof
        }

        if (Number(api.type) !== 1) {
            this.signMsg = '星布谷地验证码为Geetest v4，当前打码平台不支持'
            logger.mark(`[星布谷地签到失败]${this.log}：${this.signMsg}`)
            return null
        }
        if (!api.api || !api.resapi || !api.key) {
            this.signMsg = 'ttocr打码配置不完整'
            logger.mark(`[星布谷地签到失败]${this.log}：${this.signMsg}`)
            return null
        }
        let submit = await vall.getData('recognizeV4', challenge)
        if (!submit?.resultid) {
            this.signMsg = submit?.msg || 'ttocr提交v4验证码失败'
            logger.mark(`[星布谷地签到失败]${this.log}：${this.signMsg}`)
            return null
        }
        await common.sleep(5000)
        let result = await vall.getData('results', submit)
        let retry = 0
        while (Number(result?.status) === 2 && retry < 10) {
            await common.sleep(5000)
            result = await vall.getData('results', submit)
            retry++
        }
        let proof = this.normalizePetProof(result, challenge)
        if (!proof) {
            this.signMsg = result?.msg || 'ttocr返回的v4验证码无效'
            logger.mark(`[星布谷地签到失败]${this.log}：${this.signMsg}`)
            return null
        }
        return proof
    }

    /** 提交星布谷地签到；返回 accepted/already/unknown/failed */
    async petSign(name) {
        this.signApi = true
        let api = Cfg.getConfig('api')
        await common.sleep(3000)
        let sign = await this.mysApi.getData('sign')
        if (!sign) {
            this.signMsg = '请求异常'
            return { status: 'unknown' }
        }
        if (Number(sign.retcode) === -5003) return { status: 'already' }

        let challenge = this.getPetChallenge(sign)
        if (challenge) {
            return trackGeetest(this.mysApi, passed => this.submitPetProof(name, challenge, api, passed), 'planet')
        }

        let retcode = Number(sign.retcode)
        if (this.isPetRisk(sign) || [1034, 10035].includes(retcode) || sign.aigis ||
            /验证码|captcha|geetest|风控/i.test(String(sign.message || ''))) {
            this.signMsg = sign.message || '遇到风控或验证码'
            logger.mark(`[${name}签到失败]${this.log}：${this.signMsg}`)
            return { status: 'failed' }
        }
        if (retcode !== 0) {
            this.signMsg = sign.message || '未知错误'
            logger.mark(`[${name}签到失败]${this.log}：${this.signMsg}`)
            return { status: 'failed' }
        }
        return { status: 'accepted' }
    }

    /** 提交 Geetest v4 证明 */
    async submitPetProof(name, challenge, api, passed) {
        let proof = await this.solvePetCaptcha(challenge, api)
        if (!proof) return { status: 'failed' }
        let sign = await this.mysApi.getData('sign', proof)
        if (!sign) {
            this.signMsg = '验证码提交结果未知'
            return { status: 'unknown' }
        }
        let retcode = Number(sign.retcode)
        if (retcode === -5003) {
            passed()
            return { status: 'already' }
        }
        if (this.isPetRisk(sign) || [1034, 10035].includes(retcode) || sign.aigis || retcode !== 0) {
            this.signMsg = sign.message || '验证码提交后仍被风控'
            logger.mark(`[${name}签到失败]${this.log}：${this.signMsg}`)
            return { status: 'failed' }
        }
        passed()
        this.signMsg = '验证码成功'
        return { status: 'accepted' }
    }

    async getReward(signDay) {
        let key = `${this.mysApi.game}:rewards`

        let icon; let reward = await redis.get(key)

        if (reward) {
            reward = JSON.parse(reward)
        } else {
            await common.sleep(1000)
            let res = await this.mysApi.getData('sign_home')
            if (!res || Number(res.retcode) !== 0) return { icon: '', reward: '' }

            let data = res.data
            if (data && data.awards && data.awards.length > 0) {
                reward = data.awards

                let monthEnd = Number(moment().endOf('month').format('X')) - Number(moment().format('X'))
                redis.setEx(key, monthEnd, JSON.stringify(reward))
            }
        }
        if (reward && reward.length > 0) {
            let item = reward[signDay - 1]
            if (item?.icon && item?.name && item?.cnt) {
                icon = item.icon
                reward = `${item.name}*${item.cnt}`
            } else {
                icon = ''
                reward = ''
            }
        } else {
            icon = ''
            reward = ''
        }

        return { icon, reward }
    }

    async setCache(day) {
        let end = Number(moment().endOf('day').format('X')) - Number(moment().format('X'))
        redis.setEx(this.key, end, String(day))
    }

    async bbsSign(name) {
        this.signApi = true
        let api = Cfg.getConfig('api')
        await common.sleep(3000)
        let sign = await this.mysApi.getData('sign')
        this.signMsg = sign?.message ?? 'Too Many Requests'

        if (!sign || this.signMsg == 'Too Many Requests') {
            logger.mark(`[${name}签到失败]${this.log}：${sign?.message || this.signMsg}`)
            return false
        }

        if (sign.retcode === -5003) {
            this.signed = true
            logger.mark(`[${name}已经签到]${this.log} 第${this.ckNum}个`)
            return true
        }

        if (sign.data?.gt) {
            return trackGeetest(this.mysApi, passed => this.signGeetest(name, sign, api, passed))
        }

        if (sign.retcode === 0 && (sign?.data?.success === 0 || sign?.message === 'OK')) {
            logger.mark(`[${name}签到成功]${this.log} 第${this.ckNum}个`)
            return true
        }

        logger.mark(`[${name}签到失败]${this.log}：${sign.message} 第${this.ckNum}个`)
        return false
    }

    async signGeetest(name, sign, api, passed) {
        this.signMsg = '验证码失败'
        sign.message = '验证码失败'

        let vall = new MysApi(this.mysApi.uid, this.mysApi.cookie, {}, '', '', 'all')
        let res; let retry = 0; let test_nine = sign
        if (api.type == 0) {
            res = await vall.getData('test_nine', sign?.data)
            if (res?.data?.validate) res = {
                data: {
                    challenge: test_nine?.data?.challenge,
                    validate: res?.data?.validate
                }
            }
        } else if (api.type == 1) {
            res = await vall.getData('recognize', sign.data)
            if (res?.resultid) {
                let results = res
                await common.sleep(5000)
                res = await vall.getData('results', results)
                while ((res?.status == 2) && retry < 10) {
                    await common.sleep(5000)
                    res = await vall.getData('results', results)
                    retry++
                }
            }
        } else if (api.type == 2) {
            res = await vall.getData('in', sign.data)
            if (res?.request) {
                let request = res
                await common.sleep(5000)
                res = await vall.getData('res', request)
                while ((res?.request == 'CAPCHA_NOT_READY') && retry < 10) {
                    await common.sleep(5000)
                    res = await vall.getData('res', request)
                    retry++
                }
            }
        }

        try {
            if (res?.data?.validate || res?.request?.geetest_validate) {
                sign = await this.mysApi.getData('sign', res?.data || res?.request, false)

                if (sign.data?.gt) {
                    logger.mark(`[${name}签到失败]${this.log}：${sign.message} 第${this.ckNum}个`)
                    return false
                } else {
                    if ([0, -5003].includes(sign?.retcode)) passed()
                    this.signMsg = '验证码成功'
                    logger.mark(`[${name}签到成功]${this.log}:验证码成功 第${this.ckNum}个`)
                    return true
                }
            } else {
                logger.mark(`[${name}签到失败]${this.log}：${res.msg} 第${this.ckNum}个`)
                return false
            }
        } catch (error) {
            logger.error('签到异常：' + error)
            return false
        }
    }

    async signTask(manual) {
        if (!this.set.AutoSign && !manual) return

        if (signing) {
            /** 不再直接清锁，改为请求中止，避免两个签到任务并发跑同一批ck */
            if (manual && this?.e?.msg?.includes('重新')) {
                abortSign = true
                await this.send(true, '已请求中止当前签到任务，停止后请重新发送【#重新全部签到】')
            } else if (manual) {
                await this.send(true, '签到任务进行中，完成前请勿重复执行')
            }
            return
        }

        signing = true
        abortSign = false

        try {
            let { cks, uids } = await Cfg.signCk()
            let length = 0
            for (let game of this.set.game)
                length += uids[game].length

            let { noSignNum } = await this.getsignNum(uids, length)

            if (noSignNum <= 0 || length <= 0) {
                if (manual)
                    if (this.white['QQ'].length > 0 || (this.white['QQ'].length == 0 && this.white.Group.length > 0))
                        await this.send(true, '白名单中暂无ck需要签到')
                    else
                        await this.send(true, '暂无ck需要签到')
                return
            }
            Nosign = noSignNum

            const START = moment().unix()
            let tips = ['【开始签到任务】']

            let time = 0
            for (let i = 0; i < noSignNum; i++)
                time += (Math.floor(Math.random() * 6000)) / 1000 + 3

            if (this.white['QQ'].length > 0 || this.white.Group.length > 0)
                tips.push(`\n已开启白名单签到，仅签到白名单`)
            else
                tips.push(`\n未开启白名单签到，将签到全部ck`)

            finishTime = moment().add(time, 's').format('MM-DD HH:mm:ss')

            let smsg = `\n`
            for (let game of this.set.game)
                smsg += `${game == 'pet' ? '星布谷地' : game == 'wd' ? '未定' : game == 'bh2' ? '崩二' : game == 'bh3' ? '崩三' : game == 'zzz' ? '绝区零' : game == 'sr' ? '星铁' : '原神'}：${uids[game].length}|`
            tips.push(smsg)

            tips.push(`\n未签：${noSignNum}个`)
            if (this.white['QQ'].length > 0 || this.white.Group.length > 0)
                tips.push(` | 白名单：${this.white.Group.length > 0 ? `${this.white.Group.length}群|` : ''}${this.white['QQ'].length > 0 ? `${this.white['QQ'].length}人` : ''}`)

            tips.push(`\n预计需要：${Cfg.countTime(time)}`)
            if (time > 120) tips.push(`\n完成时间：${finishTime}`)

            logger.mark(`签到ck:${length}个，预计需要${Cfg.countTime(time)} ${finishTime} 完成`)

            await this.send(manual, tips)

            let sucNum = _.fromPairs(this.set.game.map((game) => [game, 0]))
            let finshNum = _.fromPairs(this.set.game.map((game) => [game, 0]))
            let failNum = _.fromPairs(this.set.game.map((game) => [game, 0]))
            let skipNum = _.fromPairs(this.set.game.map((game) => [game, 0]))
            let invalidNum = _.fromPairs(this.set.game.map((game) => [game, 0]))
            let invalidqq = []

            for (let g of this.set.game) {
                if (abortSign) break
                let name = g == 'pet' ? '星布谷地' : g == 'wd' ? '未定' : g == 'bh2' ? '崩二' : g == 'bh3' ? '崩三' : g == 'zzz' ? '绝区零' : g == 'sr' ? '星铁' : '原神'
                for (let i = 0; i < uids[g].length; i++) {
                    if (abortSign) break
                    this.ckNum = Number(i) + 1
                    let uid = uids[g][i]
                    let ck = cks[g][uid]
                    if (await redis.get(`${g}:Sign:${uid}`)) {
                        Nosign = Nosign - 1
                        finshNum[g]++
                        continue
                    }
                    Nosign = Nosign - 1

                    logger.mark(`自动签到[${name}]白名单用户·QQ:${ck.qq} UID:${ck.uid}`)

                    let retry = 0
                    let ret = await this.doSign(ck, ck.uid, g, name)
                    while (ret.retcode === -1000 && retry < this.set.retry && !abortSign) {
                        ret = await this.doSign(ck, ck.uid, g, name)
                        retry++
                    }

                    if (abortSign) break

                    if (ret.retcode === 0)
                        if (ret.is_sign)
                            finshNum[g]++
                        else
                            sucNum[g]++
                    else
                        if (ret.is_skip) {
                            skipNum[g]++
                        } else if (ret.is_invalid) {
                            invalidNum[g]++
                            if (!invalidqq?.includes(ck.qq))
                                invalidqq.push(ck.qq)
                        } else {
                            failNum[g]++
                        }

                    if (this.signApi)
                        this.signApi = false
                }
            }

            if (abortSign) {
                logger.mark(`签到任务已中止，剩余${Math.max(Nosign, 0)}个未处理`)
                if (manual) await this.send(true, '签到任务已中止')
                return
            }

            const END = moment().unix()
            let msg = `【签到任务完成】\n总耗时：${Cfg.countTime(END - START)}`
            for (let game of this.set.game)
                msg += `\n${game == 'pet' ? '星布谷地' : game == 'wd' ? '未定事件簿' : game == 'bh2' ? '崩坏学园2' : game == 'bh3' ? '崩坏三' : game == 'zzz' ? '绝区零' : game == 'sr' ? '崩坏：星穹铁道' : '原神'}：\n成功：${sucNum[game]} | 已签：${finshNum[game]} | 失败：${failNum[game]} | 跳过：${skipNum[game]}`

            msg += `\n失效ck：\n`
            for (let game of this.set.game)
                if (invalidNum[game] > 0)
                    msg += `${game == 'pet' ? '星布谷地' : game == 'wd' ? '未定' : game == 'bh2' ? '崩二' : game == 'bh3' ? '崩三' : game == 'zzz' ? '绝区零' : game == 'sr' ? '星铁' : '原神'}：${invalidNum[game]}|`

            msg += '\n'
            let qq = invalidqq.slice()
            let qqnum = this.set.invalid || 2
            msg += qq.map((e, i) => {
                let line = `${i + 1}. ${e}`
                if ((i + 1) % qqnum === 0)
                    line += '\n'
                else
                    line += '，'
                return line
            })

            let refreshNum = _.fromPairs(this.set.game.map((game) => [game, 0]))
            let refreshqq = []
            for (let ret of this.refreshed.values()) {
                if (!ret.ok) continue
                if (ret.game) refreshNum[ret.game] = (refreshNum[ret.game] || 0) + 1
                if (ret.qq && !refreshqq.includes(ret.qq)) refreshqq.push(ret.qq)
            }
            if (refreshqq.length > 0) {
                msg += `\n刷新ck：\n`
                for (let game of this.set.game)
                    if (refreshNum[game] > 0)
                        msg += `${game == 'pet' ? '星布谷地' : game == 'wd' ? '未定' : game == 'bh2' ? '崩二' : game == 'bh3' ? '崩三' : game == 'zzz' ? '绝区零' : game == 'sr' ? '星铁' : '原神'}：${refreshNum[game]}|`
                msg += '\n'
                let refreshQqNum = this.set.invalid || 2
                msg += refreshqq.map((e, i) => {
                    let line = `${i + 1}. ${e}`
                    if ((i + 1) % refreshQqNum === 0)
                        line += '\n'
                    else
                        line += '，'
                    return line
                })
            }

            await this.send(manual, msg)
        } finally {
            signing = false
            abortSign = false
            Nosign = 0
        }
    }

    async send(manual, msg) {
        return sendSignTaskNotice(msg, {
            manual,
            event: this.e,
            groups: this.white.signPush,
            masterQQ: manual ? undefined : cfg.masterQQ,
            master: manual ? undefined : cfg.master,
            label: '游戏签到推送',
            waitForGroup: () => common.sleep(1000)
        })
    }

    async getsignNum(uids, length) {
        let signNum = 0
        for (let g of this.set.game)
            for (let i of uids[g])
                if (await redis.get(`${g}:Sign:${i}`)) signNum++

        let noSignNum = length - signNum

        noSignNum = noSignNum > 0 ? noSignNum : 0

        return { noSignNum, signNum }
    }

    /**
     * 获取该账号刷新后的ck，按 skid(ltuid_qq) 隔离
     * 同一账号本轮只刷新一次，失败结果也会缓存，避免多uid重复请求
     * @param ck 来自 Cfg.getcks 的账号ck对象
     * @returns {Promise<{ok: boolean, ckStr: string, reason?: string}>}
     */
    async getRefreshedCk(ck, game = '') {
        let ret = this.refreshed.get(ck.skid)
        if (!ret) {
            ret = await this.upCookie(ck.qq, ck.skid)
            ret.qq = ck.qq
            ret.game = game
            this.refreshed.set(ck.skid, ret)
        } else {
            if (!ret.qq) ret.qq = ck.qq
            if (!ret.game && game) ret.game = game
        }
        if (ret.ok) ck.ck = ret.ck
        return { ok: ret.ok, ckStr: ret.ck || '', reason: ret.reason }
    }

    /**
     * 用stoken刷新ck
     * @returns {Promise<{ok: boolean, ck?: string, reason?: string}>}
     */
    async upCookie(qq, skid) {
        let { sks, ltuids } = await this.getStoken(qq)
        if (!sks || !ltuids) return { ok: false, reason: '无stoken' }

        for (let i of ltuids) {
            if (skid != `${sks[i].stuid}_${qq}`) continue

            const { ok: exchanged, ck, reason } = await MysApi.exchangeCkBySk(sks[i])
            if (!exchanged) return { ok: false, reason }

            /** 用独立的e对象绑定，不把ck写回共享的事件对象，避免污染其它用户 */
            let bindE = { user_id: qq, ck, AutoupCookie: true, logFnc: this.e?.logFnc }
            let ok = await new User(bindE).bing()
            if (!ok) {
                logger.error(`[刷新ck]qq:${qq} stuid:${sks[i].stuid} 绑定校验未通过`)
                return { ok: false, reason: '绑定校验未通过' }
            }
            logger.mark(`[刷新ck]qq:${qq} stuid:${sks[i].stuid} 刷新成功`)
            return { ok: true, ck }
        }
    }

    async getStoken(qq) {
        let sks = await Cfg.getsks(false, qq, false)
        if (_.isEmpty(sks)) return { sks: null, ltuids: null }

        let ltuids = _.map(sks, 'id')

        return { sks, ltuids }
    }
}