const { Sequelize, Model } = require('sequelize')
const mysql2 = require('mysql2')

// 云函数（SCF）为无状态环境，冷启动时禁止模型执行自动建表/改表：
// 1. 避免每个实例启动都执行大量 DDL，拖慢冷启动并造成数据库锁冲突；
// 2. 避免 role.model.js 的 force:true 清空业务表。
// 本地开发保持原有自动同步行为；部署到 SCF 时请设置环境变量 DB_AUTO_SYNC=false。
const isServerless = Boolean(
  process.env.SCF_FUNCTIONNAME || process.env.TENCENTCLOUD_RUNENV
)
if (isServerless || process.env.DB_AUTO_SYNC === 'false') {
  Model.sync = () => Promise.resolve()
}

const seq = new Sequelize(
  process.env.DB_NAME || 'xun_ri_glass',
  process.env.DB_USER || 'root',
  process.env.DB_PASSWORD || '123456',
  {
    host: process.env.DB_HOST || 'localhost',
    port: Number(process.env.DB_PORT) || 3306,
    dialect: 'mysql',
    dialectModule: mysql2,
    logging: false,
    timezone: '+08:00',
    // 云函数实例可能横向扩容，连接池必须保持小，否则容易打满 RDS 最大连接数
    pool: {
      max: Number(process.env.DB_POOL_MAX) || 2,
      min: 0,
      acquire: 30000,
      idle: 10000
    },
    define: {
      underscored: true,
      freezeTableName: true,
    },
    ...(process.env.DB_SSL === 'true'
      ? { dialectOptions: { ssl: { rejectUnauthorized: false } } }
      : {})
  }
);

seq
  .authenticate()
  .then(() => {
    console.log('mysql数据库连接成功')
  })
  .catch((err) => {
    console.log('mysql数据库连接失败', err)
  })

module.exports = seq;
