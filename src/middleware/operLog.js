// 全局操作日志中间件：每个 API 请求处理完成后写入 operator_log 表
const Log = require('../model/log.model')
const moment = require('moment')

// 不记录日志的接口前缀（如高频的通用配置读取）
const IGNORE_PREFIXES = ['/api/json', '/api/tabcol']

function isIgnored(path) {
    const lower = path.toLowerCase()
    return IGNORE_PREFIXES.some(
        (prefix) => lower === prefix || lower.startsWith(prefix + '/')
    )
}

// 接口前缀 -> 业务模块（按长度倒序匹配，避免 /api/so 抢先匹配 /api/storedata）
const MODULE_MAP = [
    ['/api/user', '用户管理'],
    ['/api/dep', '部门管理'],
    ['/api/good', '货品管理'],
    ['/api/category', '类别管理'],
    ['/api/country', '国家管理'],
    ['/api/supplier', '供应商管理'],
    ['/api/customer', '客户管理'],
    ['/api/menu', '菜单管理'],
    ['/api/auth', '权限管理'],
    ['/api/role', '角色管理'],
    ['/api/dict', '数据字典'],
    ['/api/paymethod', '支付方式'], 
    ['/api/storedata', '基础数据'],
    ['/api/so', '销售订单'],
    ['/api/mo', '生产订单'],
    ['/api/order', '订单管理'],
    ['/api/receipt', '入库管理'],
    ['/api/delivery', '出库管理'],
    ['/api/stock', '库存管理'],
    ['/api/trace', '追溯管理'],
    ['/api/log', '操作日志'],
].sort((a, b) => b[0].length - a[0].length)

// 路径末段 -> 操作动作
const ACTION_MAP = {
    login: '登录',
    login_uid: '登录',
    login_phone: '登录',
    logout: '退出登录',
    add: '新增',
    create: '新增',
    edit: '修改',
    update: '修改',
    save: '保存',
    delete: '删除',
    del: '删除',
    remove: '删除',
    import: '导入',
    export: '导出',
    upload: '上传',
    download: '下载',
    print: '打印',
    audit: '审核',
    cancel: '作废',
    submit: '提交',
    confirm: '确认',
    find: '查询',
    search: '查询',
    getlist: '查询',
    pagelist: '查询',
    getall: '查询',
    list: '查询',
    get: '查询',
}

const METHOD_ACTION = {
    GET: '查询',
    POST: '提交',
    PUT: '修改',
    PATCH: '修改',
    DELETE: '删除',
}

// 请求体里可标识业务单据的字段（按小写匹配），命中后附在日志内容里
const DETAIL_FIELDS = [
    'uuid',
    'orderno',
    'ordernum',
    'sono',
    'mono',
    'receiptno',
    'deliveryno',
    'billno',
    'code',
]

// 取接口所属模块
function resolveModule(path) {
    const lower = path.toLowerCase()
    const hit = MODULE_MAP.find(
        ([prefix]) => lower === prefix || lower.startsWith(prefix + '/')
    )
    return hit ? hit[1] : '其他'
}

// 取本次操作的动作
function resolveAction(ctx) {
    const segments = ctx.path.split('/').filter(Boolean)
    const last = (segments[segments.length - 1] || '').toLowerCase()
    return ACTION_MAP[last] || METHOD_ACTION[ctx.method] || '操作'
}

// 从请求头 X-User-Info（前端 Base64 编码的用户信息）或请求体里取操作人
function resolveOperator(ctx) {
    const raw = ctx.headers['x-user-info']
    if (raw) {
        try {
            const json = decodeURIComponent(Buffer.from(raw, 'base64').toString('utf8'))
            const info = JSON.parse(json)
            if (info && (info.user_name || info.user_id)) {
                return info.user_name || '用户' + info.user_id
            }
        } catch (e) {
            // 头部解析失败时退回到请求体
        }
    }
    const body = ctx.request.body
    if (body && typeof body === 'object') {
        return body.uid || body.operator || '匿名用户'
    }
    return '匿名用户'
}

// 从请求体里取单据号，便于在日志里定位具体业务数据
function resolveDetail(ctx) {
    const body = ctx.request.body
    if (!body || typeof body !== 'object') return ''
    const lowerBody = {}
    Object.keys(body).forEach((key) => {
        lowerBody[key.toLowerCase()] = body[key]
    })
    for (const key of DETAIL_FIELDS) {
        const value = lowerBody[key]
        if (typeof value === 'string' && value.trim()) return ' ' + value.trim()
        if (typeof value === 'number') return ' ' + value
    }
    return ''
}

async function writeLog(ctx, cost) {
    try {
        await Log.create({
            operator: resolveOperator(ctx),
            createDt: moment().format('YYYY-MM-DD HH:mm:ss'),
            module: resolveModule(ctx.path),
            content: resolveAction(ctx) + ' ' + ctx.method + ' ' + ctx.path + resolveDetail(ctx),
            remark: '状态码' + ctx.status + '，耗时' + cost + 'ms',
        })
    } catch (err) {
        // 日志写入失败不能影响正常业务响应
        console.log('操作日志写入失败:', err.message)
    }
}

module.exports = function operLog() {
    return async function (ctx, next) {
        const start = Date.now()
        try {
            await next()
        } finally {
            // 只记录业务接口，静态资源、跨域预检和忽略清单跳过
            if (ctx.path.startsWith('/api/') && ctx.method !== 'OPTIONS' && !isIgnored(ctx.path)) {
                await writeLog(ctx, Date.now() - start)
            }
        }
    }
}
