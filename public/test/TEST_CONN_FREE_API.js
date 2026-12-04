// @ts-check
/* eslint-disable no-redeclare */
/* eslint-disable indent */
/* eslint-disable quotes */
/* eslint-disable no-undef */
// @ts-nocheck
/// <reference path="@javaapi/global.d.ts" />
//可用于控制字段只读

// load('nashorn:mozilla_compat.js');
// importPackage(java.io);
// importPackage(java.sql);

/** @type {psdi.util.MXException} */
MXException = Java.type("psdi.util.MXException");

/** @type {psdi.util.MXApplicationException} */
MXApplicationException = Java.type("psdi.util.MXApplicationException");//8

/** @type {psdi.server.MXServer} */
MXServer = Java.type("psdi.server.MXServer");//13

/** @type {java.util.HashMap} */
HashMap = Java.type("java.util.HashMap");

/** @type {com.ibm.json.java.JSONArray} */
JSONArray = Java.type("com.ibm.json.java.JSONArray");
/** @type {com.ibm.json.java.JSONObject} */
JSONObject = Java.type("com.ibm.json.java.JSONObject");
/** @type {com.ibm.json.java.OrderedJSONObject} */
OrderedJSONObject = Java.type("com.ibm.json.java.OrderedJSONObject");

/** @type {psdi.mbo.MboConstants} */
MboConstants = Java.type("psdi.mbo.MboConstants");
var scriptName = service.getScriptName()

/** @type {java.lang.System} */
System = Java.type("java.lang.System");
/** @type {org.apache.log4j.Level} */
Level = Java.type("org.apache.log4j.Level");
/** @type {psdi.util.logging.MXLoggerFactory} */
MXLoggerFactory = Java.type("psdi.util.logging.MXLoggerFactory");
/** @type {psdi.util.logging.MXLogger} */
var loggerMX = MXLoggerFactory.getLogger("maximo.script." + service.getScriptName());
/** @type {jscustom.sksLogAnsiUtils} */
var sksLogAnsiUtils = service.invokeScript("SKS_LOG_ANSI_UTILS");
loggerMX.error("[" + scriptName + "]----------1");
/** @type {jscustom.AnsiLogger} */
var logger = sksLogAnsiUtils.newAnsiLogger({ logger: loggerMX, ansiOpen: true })
// logger.setLevel(Level.INFO);
logger.info("[" + scriptName + "]----------------Starting execution of script " + service.getScriptName());
logger.info("[" + scriptName + "]-------------webclientsession=" + service.webclientsession())

var WAIT_TIME_MS = 30 * 60 * 1000;
WAIT_TIME_MS = 20 * 60 * 1000
WAIT_TIME_MS = 30 * 1000
WAIT_TIME_MS = 2*60 * 1000

/** @type {java.lang.Thread} */
Thread = Java.type("java.lang.Thread");

var mxserver = MXServer.getMXServer()

//如果是多语言的表,通过下面方式设置语言环境的数据
var _langcode = "EN";
if (request.getQueryParam("_langcode") !== 'undefined' && request.getQueryParam("_langcode")) {
  _langcode = request.getQueryParam("_langcode").toUpperCase();
  userInfo.setLangCode(_langcode);
  logger.info("[" + scriptName + "] _langcode=" + _langcode + ", langCode=" + userInfo.getLocale().getLanguage());
}

/** @type {java.lang.StringBuilder} */
StringBuilder = Java.type("java.lang.StringBuilder");
/** @type {java.lang.StringBuilder} */
var debugMsg = new StringBuilder();
// 调试参数,设置为true,则会返回debugMsg
var paramDebug = false

var testType = "type1";

if (request.getQueryParam("_debug") !== 'undefined' && request.getQueryParam("_debug")) {
  //paramDebug=true
  paramDebug = request.getQueryParam("_debug") === 'true';
  logger.info("\x1b[35;40m[" + scriptName + "]------------------paramDebug=" + paramDebug + "\x1b[0m");
}

if (request.getQueryParam("_type") !== 'undefined' && request.getQueryParam("_type")) {
  testType = request.getQueryParam("_type");
}


//参数中不要包含以下参数,这些是maximo中在用的: action,distinct,maxsso,template,collectioncount,localref,relatedref 


// var clientsession = service.webclientsession();
//接口中获取不到的
// clientsession.showMessageBox(clientsession.getCurrentEvent(), "Warnning", "----删除----" + mbo.getString("STATUS"), 1);
// clientsession.showMessageBox(clientsession.getCurrentEvent(), new MXApplicationException("fusion", "TestOk"));
//成功时
var successData = {}
//多个对象处理使用同一个事务
/** @type {psdi.txn.MXTransaction} */
var mxt = null;
//因为要同一事务处理,所以mboset也要全部保存之后关闭
var tx2MboSet = null
var tx3MboSet = null

main()
function main() {

  try {

    // 管理模式下不允许执行脚本，抛出异常
    if (testType == "type1") {
      successData = process()
    } else if (testType == "type2") {
      successData = process1()
    } else {
      successData = process()

    }
    // service.
    // /** @type {psdi.security.UserInfo} */
    // var profile = userInfo.getProfile()
    var resData = {
      "status": "success",
      "data": successData,
      "message": "Script executed successfully"
    }


    if (paramDebug) {
      resData.debugMsg = debugMsg.toString();
    }

    //返回的设置到responseBody变量,String类型或者 byte[]类型
    responseBody = JSON.stringify(resData);
  } catch (error) {
    logger.info("[" + scriptName + "]----------------responseBodyTmp error.");
    logger.error(">>> [API ERROR] 全局捕获异常:", error)
    // if (e instanceof MXException || e instanceof MXApplicationException) {
    // }
    var errorMessage = "error"
    try {
      errorMessage = sksLogAnsiUtils.getErrorStackTrace(error)
      debugPrint(errorMessage);
    } catch (e) { service.log_error(">>> [API ERROR] 获取异常堆栈:") }

    var errorData = { "status": "error", "message": errorMessage }
    if (paramDebug) {
      errorData.debugMsg = debugMsg.toString();
    }
    responseBody = JSON.stringify(errorData);
  } finally {
    logger.info("[" + scriptName + "]----------------responseBodyTmp finally");
    logger.info("[" + scriptName + "]----------------responseBodyTmp=" + responseBody + ".");
  }

}

function process1() {

  var rows = [];
  var conn = null;
  var connKey = userInfo.getConnectionKey();
  try {
    var sql = "select PERSONID,DISPLAYNAME from person"
    conn = mxserver.getDBManager().getConnection(connKey);
    var ps = conn.prepareStatement(sql);
    var rs = ps.executeQuery();
    var meta = rs.getMetaData();
    var count = meta.getColumnCount();
    
    var ind=0

    while (rs.next()) {
      //加上这个,游标没遍历完,如果不close,连接不会释放
      if(++ind>2){
        break;
      }
      var row = {};
      for (var i = 1; i <= count; i++) {
        var col = String(meta.getColumnLabel(i)).toUpperCase();
        row[col] = rs.getString(i);
      }
      rows.push(row);
    }
    //等待N秒,这个时候能在 maximo-manager-panel的/maxobject/dbconnpool 查到连接池信息
    _sleep()
  } finally {
    if (conn) {
      //已验证,如果查询游标遍历完了,注释掉这个也会自动释放连接的
      // try { mxserver.getDBManager().freeConnection(connKey, conn); } catch (ignored) { }
    }
  }
  return rows;
}

function process() {
  var mboSet = null
  try {
    //这里改成要处理的表
    mboSet = service.getMboSet("PERSON", userInfo)
    mboSet.reset()
    debugPrint("person.count=" + mboSet.count())
    //以第一次获取的MboSet的事务为准,最后只调用这个mboset的save方法,其它mboset都不要调用save,否则不是同一事务
    mxt = mboSet.getMXTransaction()

    var ind=0

    for (var mbo = mboSet.moveFirst(); mbo != null; mbo = mboSet.moveNext()) {
      if(++ind>2){
        break;
      }
      debugPrint("mbo.getString('PERSONID')=" + mbo.getString("PERSONID"))
      
    }

    //示例:service获取的MboSet,使用全局事务
    var tx2MboSet = service.getMboSet("ASSET", userInfo)
    tx2MboSet.setMXTransaction(mxt)
    tx2MboSet.setWhere("1=2")
    tx2MboSet.reset()
    debugPrint("tx2MboSet.count=" + tx2MboSet.count())
    var tx3MboSet = service.getMboSet("ITEM", userInfo)
    tx3MboSet.setMXTransaction(mxt)
    tx3MboSet.setWhere("1=2")
    tx3MboSet.reset()
    debugPrint("tx3MboSet.count=" + tx3MboSet.count())

    _sleep()


  } catch (error) {
    if (mboSet) {
      mboSet.rollback()
    }
    logger.error(">>> [API ERROR] 脚本执行异常:", error)
    sksLogAnsiUtils.throwError(error)
  } finally {
    // 关闭MboSet
    _close(mboSet)
    _close(tx2MboSet)
    _close(tx3MboSet)
  }
  return "成功的数据"
}

function _sleep() {
  // 一次性等待到底（无心跳）
  try {
    debugPrint("thread sleep start")
    Thread.sleep(WAIT_TIME_MS);
    debugPrint("thread sleep end")
  } catch (e) {
    logger.error("[" + scriptName + "]-------------等待被中断: ", e)
    debugPrint("error")
  }
}

/**
 * 调试信息
 * @param {java.lang.String} msg
 * @param {boolean} noln            是否不换行
 */
function debugPrint(msg, noln) {
  logger.info("\x1b[35;40m[" + scriptName + "] " + msg + "\x1b[0m")
  debugMsg.append(msg);
  if (typeof noln === 'undefined' && !noln) {
    debugMsg.append("\n");
  }
}

/**
 * 关闭（有close方法的对象）
 */
function _closeOnly(f) {
  try {
    if (f) {
      f.close()
    }
  } catch (ignored) { }
}

/**
 * 关闭MboSet
 */
function _close(set) {
  try {
    if (set) {
      try { set.close(); } catch (ignored) { }
      try { set.cleanup(); } catch (ignored) { }
    }
  } catch (ignored) { }
}
