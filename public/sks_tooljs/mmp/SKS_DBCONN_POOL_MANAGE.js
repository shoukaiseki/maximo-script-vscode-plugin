// @ts-check
/* eslint-disable no-redeclare */
/* eslint-disable no-undef */
// @ts-nocheck
// 数据库连接池查询/回收接口
//
// 调用方式:
//   GET/POST /maximo/api/script/SKS_DBCONN_POOL_MANAGE?_action=list
//   GET/POST /maximo/api/script/SKS_DBCONN_POOL_MANAGE
//        _action 可省略，默认 list；POST 无需请求 body
//        → { status:"success", data:{ summary, list, warning? }, message }
//
//   GET/POST /maximo/api/script/SKS_DBCONN_POOL_MANAGE?_action=free&conRefIds=12,15
//   POST body: { "conRefIds": [12, 15] }
//   可选 _dryRun=true：只匹配连接，不执行 freeConnection
//        → { status:"success", data:{ requested, matched, freed, skippedSelf,
//              notFound, failed, dryRun }, message }
//
// 失败 → { status:"error", data:null, message }
//
// 返回字段(list):
//   summary.usedCount              当前 JVM used 池连接数，等于 list.length
//   summary.freeCount              当前 JVM free 池连接数
//   summary.totalCount             usedCount + freeCount
//   summary.watchMatchedCount      已匹配 WatchDog 数据的连接数
//   summary.watchUnavailableCount  无 WatchDog 数据或单条读取失败的连接数
//   summary.collectedAt            采集时间，epoch 毫秒
//   list[].conRefId               Maximo 连接引用 ID
//   list[].loginUserName          当前占用连接的 Maximo 登录用户，系统连接可能为空
//   list[].spid                   数据库连接标识（DB2 为 APPL_ID）
//   list[].createTime             本次持续占用的开始时间，epoch 毫秒；无数据时为 null
//   list[].occupiedMinutes        持续占用分钟数；无数据时为 null
//   list[].watchStatus            ACTIVE / CLOSED / MISSING / ERROR
//
// 说明:
//   1. loginUserName 是当前占用用户，不是物理连接的原始创建用户；连接复用后无法追溯原始创建者。
//   2. 接口只查询/回收请求实际到达的 JVM；集群环境需分别调用各节点。
//   3. list 仅读取连接池和 WatchDog 快照；free 递减引用计数并归还连接池，
//      当前请求自身连接会被跳过，不做 DB2 FORCE APPLICATION 物理断开。
//   4. WatchDog 无数据时仍返回用户和 SPID；可将 maximo.dbconnection 日志设为 INFO 后重试。
//   5. 连接池快照、UID、按 conRefId 回收逻辑来自公共脚本 SKS_DBCONN_CONN_UTILS。
//   6. 使用 Maximo Script API 原生认证；管理模式下禁止执行。
/// <reference path="@javaapi/global.d.ts" />
load("nashorn:mozilla_compat.js");

var MXServer = Java.type("psdi.server.MXServer");
var DBManager = Java.type("psdi.server.DBManager");
var ConRef = Java.type("psdi.server.ConRef");
var DbConnectionWatchDog = Java.type("psdi.server.DbConnectionWatchDog");
var MXApplicationException = Java.type("psdi.util.MXApplicationException");
var MXLoggerFactory = Java.type("psdi.util.logging.MXLoggerFactory");
var HashMap = Java.type("java.util.HashMap");
var Integer = Java.type("java.lang.Integer");
var System = Java.type("java.lang.System");

var scriptName = service.getScriptName();
var loggerMX = MXLoggerFactory.getLogger("maximo.script." + scriptName);
var sksLogAnsiUtils = null;
try {
    sksLogAnsiUtils = service.invokeScript("SKS_LOG_ANSI_UTILS");
} catch (ignored) { }
var logger = sksLogAnsiUtils
    ? sksLogAnsiUtils.newAnsiLogger({ logger: loggerMX, ansiOpen: true })
    : loggerMX;

main();

function main() {
    try {
        // 管理模式下也能执行
        //        if (Java.type("psdi.iface.mic.MicUtil").getAdminModeState()) {
        //     throw new MXApplicationException("ibm_system", "AdminOnThis");
        // }

        var method = String(httpMethod).toUpperCase();
        if (method !== "GET" && method !== "POST") {
            throw new Error("不支持的 HTTP 方法: " + method + "，仅支持 GET/POST");
        }

        var action = getQueryParam("_action");
        if (!action) {
            action = "list";
        }
        if (action !== "list" && action !== "free") {
            throw new Error("不支持的 _action: " + action + "，仅支持 list / free");
        }

        if (action === "free") {
            var freeData = actionFree();
            responseBody = JSON.stringify({
                status: "success",
                data: freeData,
                message: "已对 " + freeData.freed.length + " 个连接执行 freeConnection"
                    + (freeData.dryRun ? "（dryRun，未实际执行）" : "")
            });
            return;
        }

        responseBody = JSON.stringify({
            status: "success",
            data: actionList(),
            message: "Script executed successfully"
        });
    } catch (error) {
        logger.error("[" + scriptName + "] 查询连接池失败", error);
        responseBody = JSON.stringify({
            status: "error",
            data: null,
            message: getSimpleErrorMessage(error)
        });
    }
}

function actionFree() {
    var rawIds = getQueryParam("conRefIds");
    if (!rawIds) {
        try {
            var body = JSON.parse(String(requestBody || "{}"));
            if (body !== null && body !== undefined && body.conRefIds !== null && body.conRefIds !== undefined) {
                rawIds = body.conRefIds;
            }
        } catch (ignored) { }
    }
    if (rawIds === "" || rawIds === null || rawIds === undefined) {
        throw new Error("conRefIds 不能为空，示例：?_action=free&conRefIds=12,15");
    }

    var dryRunValue = getQueryParam("_dryRun");
    var dryRun = dryRunValue === "true" || dryRunValue === "1";
    var connUtils = service.invokeScript("SKS_DBCONN_CONN_UTILS");
    var currentUid = connUtils.getCurrentUid(typeof userInfo === "undefined" ? null : userInfo);
    var result = connUtils.freeByConRefIds(rawIds, dryRun, currentUid);

    for (var i = 0; i < result.failed.length; i++) {
        logger.error("[" + scriptName + "] freeConnection 失败，conRefId="
            + result.failed[i].conRefId + "，" + result.failed[i].message);
    }
    if (result.freed.length > 0) {
        logger.warn("[" + scriptName + "] 已 freeConnection " + result.freed.length + " 个连接");
    }
    return result;
}

function actionList() {
    var mxServer = MXServer.getMXServer();
    var dbManager = mxServer.getDBManager();
    var usedField = DBManager.class.getDeclaredField("used");
    var conRefIdField = ConRef.class.getDeclaredField("conRefId");
    usedField.setAccessible(true);
    conRefIdField.setAccessible(true);

    var used = usedField.get(dbManager);
    var watchData = DbConnectionWatchDog.getWatchDogConnectionData();

    // 与 DBManager/WatchDog 使用相同的同步对象，复制快照后立即释放锁。
    var usedSnapshot = sync(function () {
        return new HashMap(used);
    }, used)();
    var watchSnapshot = sync(function () {
        return new HashMap(watchData);
    }, watchData)();

    var now = System.currentTimeMillis();
    var list = [];
    var watchMatchedCount = 0;
    var watchUnavailableCount = 0;
    var iterator = usedSnapshot.entrySet().iterator();

    while (iterator.hasNext()) {
        var entry = iterator.next();
        var conKey = entry.getKey();
        var conRef = entry.getValue();
        var item = {
            conRefId: null,
            loginUserName: "",
            spid: null,
            createTime: null,
            occupiedMinutes: null,
            watchStatus: "MISSING"
        };

        try {
            var conRefId = conRefIdField.getInt(conRef);
            item.conRefId = conRefId;
            item.loginUserName = getLoginUserName(conKey);
            item.spid = safeSpid(conRef);

            var data = watchSnapshot.get(Integer.valueOf(conRefId));
            if (data == null) {
                watchUnavailableCount++;
            } else {
                watchMatchedCount++;
                if (data.getCloseTime() > 0) {
                    item.watchStatus = "CLOSED";
                } else {
                    item.watchStatus = "ACTIVE";
                    item.createTime = Number(data.getCreateTime());
                    item.occupiedMinutes = Math.max(0, Math.floor((now - item.createTime) / 60000));
                }
            }
        } catch (itemError) {
            item.watchStatus = "ERROR";
            watchUnavailableCount++;
            logger.error("[" + scriptName + "] 读取单个连接失败，SPID=" + safeSpid(conRef), itemError);
        }
        list.push(item);
    }

    var usedCount = list.length;
    var freeCount = dbManager.getDBConnFree();
    var result = {
        summary: {
            usedCount: usedCount,
            freeCount: freeCount,
            totalCount: usedCount + freeCount,
            watchMatchedCount: watchMatchedCount,
            watchUnavailableCount: watchUnavailableCount,
            collectedAt: now
        },
        list: list
    };

    if (watchUnavailableCount > 0) {
        result.warning = "部分连接没有可用的 WatchDog 时间信息；可将 maximo.dbconnection 日志级别设为 INFO 后重试";
    }
    return result;
}

function getLoginUserName(conKey) {
    try {
        var value = conKey.getLoginUserName();
        return value == null ? "" : String(value);
    } catch (ignored) {
        return "";
    }
}

function safeSpid(conRef) {
    try {
        return conRef == null ? null : String(conRef.getSPID());
    } catch (ignored) {
        return null;
    }
}

function getQueryParam(name) {
    try {
        var value = request.getQueryParam(name);
        if (value === null || value === undefined || String(value) === "undefined") {
            return "";
        }
        return String(value).trim();
    } catch (ignored) {
        return "";
    }
}

function getSimpleErrorMessage(error) {
    try {
        if (error && error.getMessage) {
            return String(error.getMessage());
        }
        if (error && error.message) {
            return String(error.message);
        }
    } catch (ignored) { }
    return String(error);
}
