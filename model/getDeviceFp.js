import fetch from 'node-fetch'
import MysApi from './mys/mysApi.js'

export default class getDeviceFp {
  static async Fp(uid, ck, game, biz, server, deviceId) {
    let ltuid
    if (game == 'bbs') {
      ltuid = uid
    } else {
      ltuid = String(ck || '').match(/(?:ltuid_v2|account_id_v2|stuid)=(\d+)/)?.[1] || ''
    }
    // 显式设备优先；未传入时保持原有随机设备行为
    let mysapi = new MysApi(uid, ck, { game, device: deviceId }, server, biz)
    let deviceFp = await redis.get(`genshin:device_fp:${ltuid}:fp`)
    let fpDevice = deviceFp ? await redis.get(`genshin:device_fp:${ltuid}:fp_device`) : ''
    if (!deviceFp) {
      deviceFp = await redis.get(`ZZZ:DEVICE_FP:${ltuid}:FP`)
      fpDevice = deviceFp ? await redis.get(`ZZZ:DEVICE_FP:${ltuid}:FP_DEVICE`) : ''
    }
    // 指纹与传入设备不一致时重新生成，避免用旧设备指纹搭配新 device_id
    if (deviceFp && deviceId && fpDevice && String(fpDevice) !== String(deviceId)) {
      deviceFp = null
    }
    let data = {}
    if (!deviceFp) {
      let bindInfo = await redis.get(`genshin:device_fp:${ltuid}:bind`) || await redis.get(`ZZZ:DEVICE_FP:${ltuid}:BIND`)
      if (bindInfo) {
        data = {
          deviceFp
        }
        try {
          bindInfo = JSON.parse(bindInfo)
          data = {
            productName: bindInfo?.deviceProduct,
            deviceType: bindInfo?.deviceName,
            modelName: bindInfo?.deviceModel,
            oaid: bindInfo?.oaid,
            osVersion: bindInfo?.androidVersion,
            deviceInfo: bindInfo?.deviceFingerprint,
            board: bindInfo?.deviceBoard
          }
        } catch (error) {
          bindInfo = null
        }
      }
      const sdk = mysapi.getUrl('getFp', data)
      let res
      try {
        res = await fetch(sdk.url, {
          headers: sdk.headers,
          method: 'POST',
          body: sdk.body
        })
      } catch (error) {
        logger.error(error.toString())
        if (!(game == 'wd' ? /^(10|20)[0-9]{7}/i : /^(1[0-9]|[6-9])[0-9]{8}/i).test(uid) || /_cn/.test(biz) || (game == 'bbs' && /cn_|_cn/.test(server))) {
          deviceFp = '38d805c20d53d'
        } else {
          deviceFp = '38d7f4c72b736'
        }
        return { deviceFp }
      }
      const fpRes = await res.json()
      logger.debug(`[米游社][设备指纹]${JSON.stringify(fpRes)}`)
      deviceFp = fpRes?.data?.device_fp
      if (!deviceFp) {
        return { deviceFp: null }
      }
      await redis.set(`genshin:device_fp:${ltuid}:fp`, deviceFp, {
        EX: 86400 * 7
      })
      await redis.set(`ZZZ:DEVICE_FP:${ltuid}:FP`, deviceFp, {
        EX: 86400 * 7
      })
      await redis.set(`genshin:device_fp:${ltuid}:fp_device`, String(mysapi._device), {
        EX: 86400 * 7
      })
      await redis.set(`ZZZ:DEVICE_FP:${ltuid}:FP_DEVICE`, String(mysapi._device), {
        EX: 86400 * 7
      })
      if (['bh3_cn', 'bh2_cn'].includes(biz) || !(game == 'wd' ? /^(10|20)[0-9]{7}/i : /^(1[0-9]|[6-9])[0-9]{8}/i).test(uid)) {
        data['deviceFp'] = deviceFp
        const deviceLogin = mysapi.getUrl('deviceLogin', data)
        const saveDevice = mysapi.getUrl('saveDevice', data)
        if (!!deviceLogin && !!saveDevice) {
          logger.debug(`[米游社][设备登录]保存设备信息`)
          try {
            logger.debug(`[米游社][设备登录]${JSON.stringify(deviceLogin)}`)
            const login = await fetch(deviceLogin.url, {
              headers: deviceLogin.headers,
              method: 'POST',
              body: deviceLogin.body
            })
            const save = await fetch(saveDevice.url, {
              headers: saveDevice.headers,
              method: 'POST',
              body: saveDevice.body
            })
            const result = await Promise.all([login.json(), save.json()])
            logger.debug(`[米游社][设备登录]${JSON.stringify(result)}`)
          } catch (error) {
            logger.error(`[米游社][设备登录]${error.message}`)
          }
        }
      }
    }

    return { deviceFp }
  }
}