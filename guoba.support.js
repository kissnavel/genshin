import Cfg from './model/Cfg.js'
import _ from 'lodash'

// 支持锅巴
export function supportGuoba() {
  let groupList = Array.from(Bot.gl.values())
  groupList = groupList.map(item => item = { label: `${item.bot_id || Bot.uin}-${item.group_name}-${item.group_id}`, value: `${item.bot_id || Bot.uin}:${item.group_id}` })
  return {
    // 插件信息，将会显示在前端页面
    // 如果你的插件没有在插件库里，那么需要填上补充信息
    // 如果存在的话，那么填不填就无所谓了，填了就以你的信息为准
    pluginInfo: {
      name: 'genshin',
      title: 'genshin',
      author: '@kissnavel',
      authorLink: 'https://github.com/kissnavel',
      link: 'https://github.com/kissnavel/genshin',
      isV3: true,
      isV2: false,
      description: '提供genshin插件体力、签到等部分功能的配置',
      // 显示图标，此为个性化配置
      // 图标可在 https://icon-sets.iconify.design 这里进行搜索
      icon: 'bx:atom',
      // 图标颜色，例：#FF0000 或 rgb(255, 0, 0)
      iconColor: 'rgb(241,212,152)',
      // 如果想要显示成图片，也可以填写图标路径（绝对路径）
      // iconPath: path.join(_paths.pluginRoot, 'resources/images/icon.png'),
    },
    // 配置项信息
    configInfo: {
      // 配置项 schemas
      schemas: [
        {
          component: 'SOFT_GROUP_BEGIN',
          label: '插件设置'
        },
        {
          field: 'config.priority',
          label: '插件优先级',
          component: 'InputNumber',
          required: true,
          componentProps: {
            placeholder: '请输入数字',
          },
        },
        {
          field: 'config.retrytime',
          label: '本体过码重试',
          bottomHelpMessage: '本体过码重试次数',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 0,
            placeholder: '请输入数字',
          },
        },
        {
          field: 'config.invalid',
          label: '失效QQ每行显示',
          bottomHelpMessage: '(签到福利|社区)自动签到失效QQ每行显示个数',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 1,
            placeholder: '请输入数字',
          },
        },
        {
          field: 'config.myspanel',
          label: '米游社更新面板',
          bottomHelpMessage: '是否开启米游社更新面板',
          component: 'Switch',
        },
        {
          field: 'config.myspanelCD',
          label: '米游社更新面板CD',
          bottomHelpMessage: '米游社更新面板CD，单位秒',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 120,
            placeholder: '请输入CD',
          },
        },
        {
          field: 'config.challenge',
          label: '星铁深渊',
          bottomHelpMessage: '是否开启星铁深渊',
          component: 'Switch',
        },
        {
          component: 'SOFT_GROUP_BEGIN',
          label: '自动兑换码设置'
        },
        {
          field: 'config.autoExchangeEnable',
          label: '自动兑换码',
          bottomHelpMessage: '是否开启前瞻兑换码自动兑换（全员自动，仅国服；B服账号网页接口不支持，会自动跳过）。首次运行只记录基线，之后新增绑定账号会补兑当前可用码；设备优先级：绑定设备 > 绑定资料 > 已有固定设备 > CK原设备',
          component: 'Switch',
        },
        {
          field: 'config.autoExchangeTime',
          label: '自动兑换扫描cron',
          bottomHelpMessage: '自动兑换扫描定时表达式，默认每30分钟，修改后需要重启；不会写可以百度"cron定时表达式"',
          component: 'Input',
          required: true,
          componentProps: {
            placeholder: '请输入定时表达式',
          },
        },
        {
          field: 'config.autoExchangeInterval',
          label: '单码兑换间隔',
          bottomHelpMessage: '单个兑换码之间的间隔（毫秒），默认6000，会叠加±30%随机抖动，最终不低于5200ms，值越大越安全',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 5200,
            placeholder: '请输入毫秒数（最低5200）',
          },
        },
        {
          field: 'config.autoExchangeConcurrency',
          label: '账号并发数',
          bottomHelpMessage: '同时处理的账号数（1-8，默认3）；越大扫描越快，但请求更密集',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 1,
            max: 8,
            placeholder: '请输入1-8',
          },
        },
        {
          field: 'config.autoExchangePushGroup',
          label: '兑换结果推送群',
          bottomHelpMessage: '自动兑换结果汇总消息推送至群；群消息按游戏和原因展示失败QQ，主人会额外收到账号/兑换码明细；留空则只推送框架全局主人',
          component: 'Select',
          componentProps: {
            allowAdd: true,
            allowDel: true,
            mode: 'multiple',
            options: groupList
          }
        },
        {
          component: 'SOFT_GROUP_BEGIN',
          label: 'api设置'
        },
        {
          field: 'api.type',
          label: '使用的平台',
          bottomHelpMessage: '0：test_nine；1：ttocr.com；2：2captcha.com。星布谷地Geetest v4支持test_nine（需服务端支持version=4）和ttocr',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 0,
            max: 2,
            placeholder: '请输入类型',
          },
        },
        {
          field: 'api.api',
          label: '使用的api',
          bottomHelpMessage: 'test_nine、ttocr、2captcha必填',
          component: 'Input',
          componentProps: {
            placeholder: '例：https://api.example.com/recognize',
          },
        },
        {
          field: 'api.resapi',
          label: '使用的resapi',
          bottomHelpMessage: 'ttocr、2captcha必填',
          component: 'Input',
          componentProps: {
            placeholder: '例：https://api.example.com/results',
          },
        },
        {
          field: 'api.key',
          label: 'api、resapi需要的key',
          bottomHelpMessage: 'ttocr、2captcha必填',
          component: 'Input',
          componentProps: {
            placeholder: '例：appkey=***',
          },
        },
        {
          field: 'api.query',
          label: 'api需要的其他参数',
          bottomHelpMessage: '除“key、gt、challenge”以外的，ttocr、2captcha必填',
          component: 'Input',
          componentProps: {
            placeholder: '例: referer=***',
          },
        },
        {
          field: 'api.itemidV4',
          label: 'ttocr v4任务类型',
          bottomHelpMessage: 'ttocr识别Geetest v4使用的itemid，星布谷地签到默认488',
          component: 'Input',
          componentProps: {
            placeholder: '默认488',
          },
        },
        {
          field: 'api.referer',
          label: 'ttocr v4页面地址',
          bottomHelpMessage: 'ttocr识别Geetest v4使用的页面地址，星布谷地签到默认act.mihoyo.com',
          component: 'Input',
          componentProps: {
            placeholder: 'https://act.mihoyo.com/',
          },
        },
        {
          field: 'api.resquery',
          label: 'resapi需要的其他参数',
          bottomHelpMessage: '除“key”以外的，2captcha必填',
          component: 'Input',
          componentProps: {
            placeholder: '例: action=***',
          },
        },
        {
          component: 'SOFT_GROUP_BEGIN',
          label: 'GT-Manual设置'
        },
        {
          field: 'api.startApi',
          label: '开启或关闭手动api',
          bottomHelpMessage: '使用他人的手动api或者不想使用手动请关闭',
          component: 'Switch',
        },
        {
          field: 'api.Host',
          label: '手动ip',
          bottomHelpMessage: '你的手动ip',
          component: 'Input',
          componentProps: {
            placeholder: '例: 127.0.0.1',
          },
        },
        {
          field: 'api.Port',
          label: '手动端口',
          bottomHelpMessage: '你的手动端口',
          component: 'InputNumber',
          componentProps: {
            min: 0,
            placeholder: '例: 3000',
          },
        },
        {
          field: 'api.Address',
          label: '手动地址',
          bottomHelpMessage: '你的手动地址(反向代理需要，不使用反向代理请保持ip、端口一致)',
          component: 'Input',
          componentProps: {
            placeholder: '例: http://127.0.0.1:3000',
          },
        },
        {
          field: 'api.verifyAddr',
          label: '手动api',
          bottomHelpMessage: '使用他人的手动api请修改(使用自己的手动api请保持ip、端口一致)',
          component: 'Input',
          componentProps: {
            placeholder: '例: http://127.0.0.1:3000/GTest/register',
          },
        },
        {
          field: 'api.GtestType',
          label: '类型',
          bottomHelpMessage: '0:仅手动；1:仅自动；2:自动失败换手动',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 0,
            max: 2,
            placeholder: '请输入类型',
          },
        },
        {
          component: 'SOFT_GROUP_BEGIN',
          label: '游戏签到设置'
        },
        {
          field: 'config.AutoSign',
          label: '自动签到',
          bottomHelpMessage: '是否开启米游社签到福利每日自动签到',
          component: 'Switch',
        },
        {
          field: 'config.signTime',
          label: '自动签到cron',
          bottomHelpMessage: '自动签到定时表达式，不会写可以百度"cron定时表达式"',
          component: 'Input',
          required: true,
          componentProps: {
            placeholder: '请输入定时表达式',
          },
        },
        {
          field: 'config.game',
          label: '签到游戏',
          bottomHelpMessage: '可签到游戏设置，原神: gs；星铁: sr；绝区零: zzz；崩三: bh3；崩二: bh2；未定: wd；星布: pet',
          component: 'GTags',
          componentProps: {
            allowAdd: true,
            allowDel: true,
          },
        },
        {
          field: 'config.retry',
          label: '签到重试次数',
          bottomHelpMessage: '签到失败后重试次数',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 0,
            placeholder: '请输入次数',
          },
        },
        {
          field: 'config.recall',
          label: '签到消息撤回',
          bottomHelpMessage: '签到消息撤回时间，单位秒',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 0,
            placeholder: '请输入时间',
          },
        },
        {
          field: 'config.Autodelck',
          label: '自动删除ck',
          bottomHelpMessage: '是否开启自动删除ck',
          component: 'Switch',
        },
        {
          component: 'SOFT_GROUP_BEGIN',
          label: '社区签到设置'
        },
        {
          field: 'config.AutobbsSign',
          label: '社区自动签到',
          bottomHelpMessage: '是否开启每日社区自动签到',
          component: 'Switch',
        },
        {
          field: 'config.bbsSignTime',
          label: '社区签到cron',
          bottomHelpMessage: '社区自动签到定时表达式，不会写可以百度"cron定时表达式"',
          component: 'Input',
          required: true,
          componentProps: {
            placeholder: '请输入定时表达式',
          },
        },
        {
          field: 'config.bbsRetry',
          label: '社区签到重试',
          bottomHelpMessage: '社区签到失败后重试次数',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 0,
            placeholder: '请输入次数',
          },
        },
        {
          field: 'config.ddos',
          label: '社区签到DDos',
          bottomHelpMessage: '开启后可加快社区自动签到速度，但不建议0-1点大量并发',
          component: 'Switch',
        },
        {
          field: 'config.ddostime',
          label: '社区ddos限制',
          bottomHelpMessage: '社区自动签到每15~30秒同时签到多少个',
          component: 'InputNumber',
          componentProps: {
            min: 0,
            placeholder: '请输入并发数',
          },
        },
        {
          field: 'config.Autodelsk',
          label: '自动删除sk',
          bottomHelpMessage: '是否开启自动删除sk',
          component: 'Switch',
        },
        {
          component: 'SOFT_GROUP_BEGIN',
          label: '体力查询·推送设置'
        },
        {
          field: 'config.Note',
          label: '体力查询',
          bottomHelpMessage: '是否开启体力查询',
          component: 'Switch',
        },
        {
          field: 'config.NoteTask',
          label: '体力推送',
          bottomHelpMessage: '是否开启体力推送',
          component: 'Switch',
        },
        {
          field: 'config.TaskTime',
          label: '体力推送cron',
          bottomHelpMessage: '体力推送定时表达式，不会写可以百度"cron定时表达式"',
          component: 'Input',
          required: true,
          componentProps: {
            placeholder: '请输入定时表达式',
          },
        },
        {
          field: 'config.sendCD',
          label: '体力推送CD',
          bottomHelpMessage: 'uid推送过一次后多久才能再次推送，单位小时',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 0,
            placeholder: '请输入CD',
          },
        },
        {
          field: 'config.TaskMsg',
          label: '体力推送文案',
          component: 'Input',
          componentProps: {
            placeholder: '请输入定时表达式',
          },
        },
        {
          field: 'config.gs_Resin',
          label: '原神默认阈值',
          bottomHelpMessage: '原神体力推送初始默认阈值，开启推送后变为每人单独配置',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 100,
            placeholder: '请输入阈值，最低100',
          },
        },
        {
          field: 'config.sr_Resin',
          label: '星铁默认阈值',
          bottomHelpMessage: '星铁开拓力推送初始默认阈值，开启推送后变为每人单独配置',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 150,
            placeholder: '请输入阈值，最低150',
          },
        },
        {
          field: 'config.zzz_Resin',
          label: '绝区零默认阈值',
          bottomHelpMessage: '绝区零电量推送初始默认阈值，开启推送后变为每人单独配置',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 120,
            placeholder: '请输入阈值，最低120',
          },
        },
        {
          field: 'config.forward',
          label: '体力合并转发',
          bottomHelpMessage: '体力查询时，单次发送的文字消息+图片大于几条时合并转发',
          component: 'InputNumber',
          required: true,
          componentProps: {
            min: 2,
            placeholder: '请输入数字',
          },
        },
        {
          component: 'SOFT_GROUP_BEGIN',
          label: '禁用/解禁UID设置'
        },
        {
          field: 'banuid.gs',
          label: '禁用/解禁原神UID',
          bottomHelpMessage: '禁用/解禁原神UID，依次添加或删除',
          component: 'GTags',
          componentProps: {
            allowAdd: true,
            allowDel: true,
          },
        },
        {
          field: 'banuid.sr',
          label: '禁用/解禁星铁UID',
          bottomHelpMessage: '禁用/解禁星铁UID，依次添加或删除',
          component: 'GTags',
          componentProps: {
            allowAdd: true,
            allowDel: true,
          },
        },
        {
          field: 'banuid.zzz',
          label: '禁用/解禁绝区零UID',
          bottomHelpMessage: '禁用/解禁绝区零UID，依次添加或删除',
          component: 'GTags',
          componentProps: {
            allowAdd: true,
            allowDel: true,
          },
        },
        {
          field: 'banuid.bh3',
          label: '禁用/解禁崩三UID',
          bottomHelpMessage: '禁用/解禁崩三UID，依次添加或删除',
          component: 'GTags',
          componentProps: {
            allowAdd: true,
            allowDel: true,
          },
        },
        {
          field: 'banuid.bh2',
          label: '禁用/解禁崩二UID',
          bottomHelpMessage: '禁用/解禁崩二UID，依次添加或删除',
          component: 'GTags',
          componentProps: {
            allowAdd: true,
            allowDel: true,
          },
        },
        {
          field: 'banuid.wd',
          label: '禁用/解禁未定UID',
          bottomHelpMessage: '禁用/解禁未定UID，依次添加或删除',
          component: 'GTags',
          componentProps: {
            allowAdd: true,
            allowDel: true,
          },
        },
        {
          field: 'banuid.pet',
          label: '禁用/解禁星布UID',
          bottomHelpMessage: '禁用/解禁星布UID，依次添加或删除',
          component: 'GTags',
          componentProps: {
            allowAdd: true,
            allowDel: true,
          },
        },
        {
          component: 'SOFT_GROUP_BEGIN',
          label: '白名单设置'
        },
        {
          field: 'config.whiteSign',
          label: '非自动签到群白名单',
          bottomHelpMessage: '非(签到福利|社区)自动签到时是否开启群白名单',
          component: 'Switch',
        },
        {
          field: 'config.whiteGroup',
          label: '自动签到群和QQ白名单',
          bottomHelpMessage: '(签到福利|社区)自动签到时是否同时开启群和QQ白名单，关闭则仅使用QQ白名单\n注意：部分适配器可能不支持群白名单',
          component: 'Switch',
        },
        {
          field: 'white.Group',
          label: '签到白名单群',
          bottomHelpMessage: '只让这些群可用签到',
          component: 'Select',
          componentProps: {
            allowAdd: true,
            allowDel: true,
            mode: 'multiple',
            options: groupList
          }
        },
        {
          field: 'white.signPush',
          label: '自动签到推送',
          bottomHelpMessage: '米游社签到福利自动签到消息推送至群',
          component: 'Select',
          componentProps: {
            allowAdd: true,
            allowDel: true,
            mode: 'multiple',
            options: groupList
          }
        },
        {
          field: 'white.bbsPush',
          label: '社区签到推送',
          bottomHelpMessage: '社区自动签到消息推送至群',
          component: 'Select',
          componentProps: {
            allowAdd: true,
            allowDel: true,
            mode: 'multiple',
            options: groupList
          }
        }
      ],
      // 获取配置数据方法（用于前端填充显示数据）
      getConfigData() {
        return {
          api: Cfg.getConfig('api'),
          white: Cfg.getConfig('white'),
          config: Cfg.getConfig('config'),
          banuid: Cfg.getConfig('banuid')
        }
      },
      // 设置配置的方法（前端点确定后调用的方法）
      setConfigData(data, { Result }) {
        for (const key in data) {
          let split = key.split('.')
          let config = Cfg.getConfig(split[0])
          if (_.isEqual(config[split[1]], data[key])) continue
          config[split[1]] = data[key]
          Cfg.setConfig(split[0], config)
        }
        return Result.ok({}, '保存成功~')
      },
    },
  }
}
