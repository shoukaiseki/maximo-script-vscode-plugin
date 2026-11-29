// @ts-check
/* eslint-disable no-redeclare */
/* eslint-disable no-undef */
// @ts-nocheck
/// <reference path="@javaapi/global.d.ts" />
load("nashorn:mozilla_compat.js");

/**
 * 清理当前 JVM 中持续占用超过阈值的 Maximo 数据库连接。
 * 默认仅记录候选连接，确认日志后再将 sks.dbconn.autoclose.dryrun 设为 0。
 *
 * sks.dbconn.autoclose.maxageminutes：持续占用阈值，默认 180 分钟。
 * sks.dbconn.autoclose.dryrun：1 仅记录，0 执行清理，默认 1。
 * sks.dbconn.autoclose.physicalclose：1 物理关闭并移出连接池，0 强制归还连接池，默认 1。
 * sks.dbconn.autoclose.excludeusers：逗号分隔的排除用户，例如 MAXADMIN,INTADMIN。
 *
 * 需要 maximo.dbconnection=INFO，否则 WatchDog 不记录连接创建时间。
 * userName 是当前占用连接的 Maximo 用户，不是物理连接的原始创建用户。
 *
 * ---------------------------------------------------------------------------
 * HTTP 接口（按 conRefId 批量回收连接）:
 *   GET/POST /maximo/api/script/AUSKS_CRONTASK_AUTO_CLOSE_DBCONN?_action=free&conRefIds=12,15
 *   POST body: { "conRefIds": [12, 15] }
 *   可选 _dryRun=true：只匹配连接，不执行 freeConnection
 *        → {
 *            status: "success" | "error",
 *            data: {
 *              requested:  [12, 15],
 *              matched:    [ { conRefId, loginUserName, spid } ],
 *              freed:      [ { conRefId, loginUserName, spid } ],
 *              skippedSelf:[ ... ],   // 当前请求自身连接，跳过
 *              notFound:   [ 99 ],
 *              failed:     [ { conRefId, message } ],
 *              dryRun:     false
 *            },
 *            message
 *          }
 *
 *   说明:
 *   1. 对每个 conRefId 调用 DBManager.freeConnection(ConnectionKeyLight)，递减引用计数并归还连接池；
 *      是否提交由 commitOnConnectionFree 决定，不做 DB2 FORCE APPLICATION 物理断开。
 *   2. conRefId 取自 SKS_DBCONN_POOL_MANAGE 或本脚本日志中的 conRefId。
 *   3. 只处理当前 JVM；集群环境需分别调用各节点。
 *   4. 当前请求自身连接不会被回收。
 * ---------------------------------------------------------------------------
 */
var MXServer = Java.type("psdi.server.MXServer");
var DBManager = Java.type("psdi.server.DBManager");
var ConRef = Java.type("psdi.server.ConRef");
var DbConnectionWatchDog = Java.type("psdi.server.DbConnectionWatchDog");
var MXLoggerFactory = Java.type("psdi.util.logging.MXLoggerFactory");
var HashMap = Java.type("java.util.HashMap");
var Integer = Java.type("java.lang.Integer");
var System = Java.type("java.lang.System");

var scriptName = service.getScriptName();
var loggerMX = MXLoggerFactory.getLogger("maximo.script." + scriptName);
var sksLogAnsiUtils = service.invokeScript("SKS_LOG_ANSI_UTILS");
var logger = sksLogAnsiUtils.newAnsiLogger({ logger: loggerMX, ansiOpen: true });

var MAX_AGE_MINUTES = readPositiveInt("sks.dbconn.autoclose.maxageminutes", 180);
var DRY_RUN = readBoolean("sks.dbconn.autoclose.dryrun", true);
var PHYSICAL_CLOSE = readBoolean("sks.dbconn.autoclose.physicalclose", true);
var EXCLUDED_USERS = parseUsers(readProperty("sks.dbconn.autoclose.excludeusers", ""));

if (isApiRequest()) {
    runApi();
} else {
    try {
        main();
    } catch (e) {
        logger.error("[" + scriptName + "] 自动清理数据库连接失败", e);
        sksLogAnsiUtils.throwError(e);
    }
}

function isApiRequest() {
    try {
        return typeof request !== "undefined" && request != null;
    } catch (ignored) {
        return false;
    }
}

function runApi() {
    try {
        var method = String(httpMethod).toUpperCase();
        if (method !== "GET" && method !== "POST") {
            throw new Error("不支持的 HTTP 方法：" + method + "，仅支持 GET/POST");
        }

        var action = getQueryParam("_action");
        if (!action) {
            action = "free";
        }
        if (action !== "free") {
            throw new Error("不支持的 _action：" + action + "，仅支持 free");
        }

        var dryRunValue = getQueryParam("_dryRun");
        var dryRun = dryRunValue === "true" || dryRunValue === "1";
        var data = freeConnections(parseConRefIds(), dryRun);
        responseBody = JSON.stringify({
            status: "success",
            data: data,
            message: "已对 " + data.freed.length + " 个连接执行 freeConnection"
                + (dryRun ? "（dryRun，未实际执行）" : "")
        });
    } catch (error) {
        logger.error("[" + scriptName + "] 回收连接接口失败", error);
        responseBody = JSON.stringify({
            status: "error",
            data: null,
            message: getSimpleErrorMessage(error)
        });
    }
}

function parseConRefIds() {
    var values = [];
    var raw = getQueryParam("conRefIds");
    if (raw) {
        values = raw.split(",");
    } else {
        try {
            var body = JSON.parse(String(requestBody || "{}"));
            if (body != null && body.conRefIds != null) {
                values = Array.isArray(body.conRefIds)
                    ? body.conRefIds
                    : String(body.conRefIds).split(",");
            }
        } catch (ignored) { }
    }

    var ids = [];
    var seen = {};
    for (var i = 0; i < values.length; i++) {
        var id = parseInt(String(values[i]).trim(), 10);
        if (isFinite(id) && id > 0 && !seen[id]) {
            seen[id] = true;
            ids.push(id);
        }
    }
    return ids;
}

function freeConnections(ids, dryRun) {
    if (ids.length === 0) {
        throw new Error("conRefIds 不能为空，示例：?_action=free&conRefIds=12,15");
    }

    var dbManager = MXServer.getMXServer().getDBManager();
    var usedField = DBManager.class.getDeclaredField("used");
    var conRefIdField = ConRef.class.getDeclaredField("conRefId");
    usedField.setAccessible(true);
    conRefIdField.setAccessible(true);

    var used = usedField.get(dbManager);
    var snapshot = sync(function () {
        return new HashMap(used);
    }, used)();

    var currentUid = getCurrentUid();
    var wanted = {};
    var i;
    for (i = 0; i < ids.length; i++) {
        wanted[ids[i]] = true;
    }

    var matched = [];
    var freed = [];
    var skippedSelf = [];
    var notFound = [];
    var failed = [];
    var found = {};
    var iterator = snapshot.entrySet().iterator();

    while (iterator.hasNext()) {
        var entry = iterator.next();
        var conKey = entry.getKey();
        var conRef = entry.getValue();
        var conRefId;

        try {
            conRefId = conRefIdField.getInt(conRef);
        } catch (readError) {
            continue;
        }
        if (!wanted[conRefId]) {
            continue;
        }

        found[conRefId] = true;
        var info = {
            conRefId: conRefId,
            loginUserName: getLoginUserName(conKey),
            spid: safeSpid(conRef)
        };
        matched.push(info);

        if (currentUid !== "" && String(conKey.getUID()) === currentUid) {
            skippedSelf.push(info);
            continue;
        }
        if (dryRun) {
            continue;
        }

        try {
            // 递减引用计数并归还连接池；是否提交由 commitOnConnectionFree 决定。
            dbManager.freeConnection(conKey);
            freed.push(info);
            logger.warn("[" + scriptName + "] 已 freeConnection，conRefId=" + conRefId
                + "，user=" + info.loginUserName + "，SPID=" + info.spid);
        } catch (freeError) {
            failed.push({
                conRefId: conRefId,
                message: getSimpleErrorMessage(freeError)
            });
            logger.error("[" + scriptName + "] freeConnection 失败，conRefId=" + conRefId, freeError);
        }
    }

    for (i = 0; i < ids.length; i++) {
        if (!found[ids[i]]) {
            notFound.push(ids[i]);
        }
    }

    return {
        requested: ids,
        matched: matched,
        freed: freed,
        skippedSelf: skippedSelf,
        notFound: notFound,
        failed: failed,
        dryRun: dryRun
    };
}

function getCurrentUid() {
    try {
        if (typeof userInfo === "undefined" || userInfo == null) {
            return "";
        }
        var key = userInfo.getConnectionKey().getConKeyLight();
        return key == null ? "" : String(key.getUID());
    } catch (ignored) {
        return "";
    }
}

function getQueryParam(name) {
    try {
        var value = request.getQueryParam(name);
        if (value == null || String(value) === "undefined") {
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

function main() {
    var mxServer = MXServer.getMXServer();
    var dbManager = mxServer.getDBManager();
    var usedField = DBManager.class.getDeclaredField("used");
    var conRefIdField = ConRef.class.getDeclaredField("conRefId");
    usedField.setAccessible(true);
    conRefIdField.setAccessible(true);

    var used = usedField.get(dbManager);
    var watchData = DbConnectionWatchDog.getWatchDogConnectionData();

    // DBManager 和 WatchDog 都使用对应对象作为同步锁，先复制再处理，避免遍历期间被其他线程修改。
    var usedSnapshot = sync(function () {
        return new HashMap(used);
    }, used)();
    var watchSnapshot = sync(function () {
        return new HashMap(watchData);
    }, watchData)();

    var currentKey = runAsUserInfo == null ? null : runAsUserInfo.getConnectionKey().getConKeyLight();
    var currentUid = currentKey == null ? "" : currentKey.getUID().toString();
    var thresholdMillis = MAX_AGE_MINUTES * 60 * 1000;
    var now = System.currentTimeMillis();
    var scanned = 0;
    var expired = 0;
    var closed = 0;
    var withoutWatchData = 0;

    logger.info("[" + scriptName + "] 开始扫描，阈值=" + MAX_AGE_MINUTES
        + " 分钟，dryRun=" + DRY_RUN + "，physicalClose=" + PHYSICAL_CLOSE
        + "，used=" + usedSnapshot.size() + "，watchData=" + watchSnapshot.size());

    var iterator = usedSnapshot.entrySet().iterator();
    while (iterator.hasNext()) {
        var entry = iterator.next();
        var conKey = entry.getKey();
        var conRef = entry.getValue();
        scanned++;

        try {
            var conRefId = conRefIdField.getInt(conRef);
            var data = watchSnapshot.get(Integer.valueOf(conRefId));
            if (data == null || data.getCloseTime() > 0) {
                withoutWatchData++;
                continue;
            }

            var ageMillis = now - data.getCreateTime();
            if (ageMillis < thresholdMillis) {
                continue;
            }

            var userName = conKey.getLoginUserName();
            userName = userName == null ? "" : String(userName).trim();
            var uid = conKey.getUID().toString();
            if (uid === currentUid) {
                logger.info("[" + scriptName + "] 跳过定时任务自身连接，SPID=" + conRef.getSPID());
                continue;
            }
            if (userName === "") {
                logger.info("[" + scriptName + "] 跳过系统连接，SPID=" + conRef.getSPID());
                continue;
            }
            if (EXCLUDED_USERS[userName.toUpperCase()]) {
                logger.info("[" + scriptName + "] 跳过排除用户 " + userName + "，SPID=" + conRef.getSPID());
                continue;
            }

            expired++;
            var ageMinutes = Math.floor(ageMillis / 60000);
            var message = "user=" + userName + "，SPID=" + conRef.getSPID()
                + "，conRefId=" + conRefId + "，持续占用=" + ageMinutes + " 分钟";

            if (DRY_RUN) {
                logger.warn("[" + scriptName + "] [DRY-RUN] 发现超龄连接，" + message);
                continue;
            }

            if (PHYSICAL_CLOSE) {
                // 即使物理关闭失败，也要清理 used 池引用，避免留下半关闭连接。
                try {
                    conRef.close();
                } finally {
                    dbManager.forceFreeConnection(conKey);
                }
            } else {
                dbManager.forceFreeConnection(conKey);
            }
            closed++;
            logger.warn("[" + scriptName + "] 已"
                + (PHYSICAL_CLOSE ? "物理关闭并移除" : "强制归还连接池") + "，" + message);
        } catch (itemError) {
            logger.error("[" + scriptName + "] 处理连接失败，SPID=" + safeSpid(conRef), itemError);
        }
    }

    if (withoutWatchData > 0) {
        logger.warn("[" + scriptName + "] 有 " + withoutWatchData
            + " 个连接没有 WatchDog 创建时间，已跳过。请将 maximo.dbconnection 日志级别设为 INFO，"
            + "否则 Maximo 不记录连接持续占用时间。");
    }

    logger.info("[" + scriptName + "] 扫描完成：scanned=" + scanned
        + "，expired=" + expired + "，closed=" + closed
        + "，withoutWatchData=" + withoutWatchData + "，dryRun=" + DRY_RUN);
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
        return conRef == null ? "unknown" : conRef.getSPID();
    } catch (ignored) {
        return "unknown";
    }
}

function readProperty(name, defaultValue) {
    try {
        var value = MXServer.getMXServer().getProperty(name);
        return value == null || String(value).trim() === "" ? defaultValue : String(value).trim();
    } catch (ignored) {
        return defaultValue;
    }
}

function readPositiveInt(name, defaultValue) {
    var value = Number(readProperty(name, String(defaultValue)));
    return isFinite(value) && value > 0 ? Math.floor(value) : defaultValue;
}

function readBoolean(name, defaultValue) {
    var value = readProperty(name, defaultValue ? "1" : "0").toLowerCase();
    return value === "1" || value === "true" || value === "yes" || value === "y";
}

function parseUsers(value) {
    var users = {};
    if (!value) {
        return users;
    }
    var parts = String(value).split(",");
    for (var i = 0; i < parts.length; i++) {
        var user = parts[i].trim().toUpperCase();
        if (user) {
            users[user] = true;
        }
    }
    return users;
}
