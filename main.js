process.env.TZ = 'Asia/Shanghai'

//http 服务模块
const app1 = require('./src/app/index.js')
// 本地默认 10011；云托管容器通过环境变量 PORT=80 注入，SCF 通过 scf_bootstrap 注入 PORT=9000
const port1 = Number(process.env.PORT) || 10011
app1.listen(port1, '0.0.0.0', () => {
    console.log(" @@@@@@@@@@-------------汽车玻璃仓库系统后台服务成功开启,正在监听" + port1 + "端口------------@@@@@@@@@@")
})
