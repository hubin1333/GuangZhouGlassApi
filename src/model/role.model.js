// 角色
const {
  DataTypes
} = require('sequelize')

const seq = require('../db/seq_mysql')

// 创建模型()
const Role = seq.define('sys_role', {
  // id 会被sequelize自动创建, 管理
    roleNo: {
      type: DataTypes.STRING,
      allowNull: true,   
      comment: '角色编号',
    },
  roleName: {
    type: DataTypes.STRING,
    allowNull: true, 
    comment: '角色名称',
  }, 
  roleDesc: {
    type: DataTypes.STRING,
    allowNull: true, 
    comment: '角色描述',
  }, 
  status: {
    type: DataTypes.STRING,
    allowNull: true, 
    comment: '角色状态',
  },
  remark:{
    type: DataTypes.STRING,
    allowNull: true, 
    comment: ' ',
  },
  status: {
    type: DataTypes.STRING,
    allowNull: true,
    defaultValue: '1',
    comment: '状态：1开启，2停用',
  },
 
},{
  tableName:'sys_role',  
  timestamps: false
})

// 同步数据库(表不存在时创建)；不能使用 force，否则每次启动都会清空角色表
Role.sync({alter: true})

module.exports = Role
