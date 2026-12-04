// @ts-check
/* eslint-disable no-redeclare */
/* eslint-disable no-undef */
// @ts-nocheck
/// <reference path="@javaapi/global.d.ts" />
load("nashorn:mozilla_compat.js");

/**
 * 数据库连接池公共方法（供 SKS_DBCONN_POOL_MANAGE、SKS_CRONTASK_AUTO_CLOSE_DBCONN 共用）
 *
 * 调用方式（1 参数形式返回脚本全局函数对象）:
 *   var connUtils = service.invokeScript("SKS_DBCONN_CONN_UTILS");
 *   connUtils.getUsedConnections();
 *   connUtils.freeByConRefIds(ids, dryRun, currentUid);
 *   connUtils.getCurrentUid(userInfo);
 *
 * getUsedConnections() 返回当前 JVM used 池快照:
 *   [ { conRefId, conKey, conRef, loginUserName, spid } ]
 *
 * freeByConRefIds(ids, dryRun, currentUid) 返回:
 *   { requested, matched, freed, skippedSelf, notFound, failed, dryRun }
 *   说明: 递减引用计数并归还连接池；当前请求自身连接跳过；不做 DB2 FORCE APPLICATION。
 *
 * 说明:
 *   1. 只处理当前 JVM；集群环境需分别调用各节点。
 *   2. loginUserName 是当前占用连接的 Maximo 用户，系统连接可能为空。
 *   3. conRefId 来自 DBManager.used 池中 ConRef 的私有字段，Maximo 升级后需复核字段名。
 */
var MXServer = Java.type("psdi.server.MXServer");
var DBManager = Java.type("psdi.server.DBManager");
var ConRef = Java.type("psdi.server.ConRef");
var HashMap = Java.type("java.util.HashMap");

/**
 * 当前 JVM used 池连接快照
 * @return {Array} [{ conRefId, conKey, conRef, loginUserName, spid }]
 */
function getUsedConnections() {
    var dbManager = MXServer.getMXServer().getDBManager();
    var usedField = DBManager.class.getDeclaredField("used");
    var conRefIdField = ConRef.class.getDeclaredField("conRefId");
    usedField.setAccessible(true);
    conRefIdField.setAccessible(true);

    var used = usedField.get(dbManager);
    // 与 DBManager 使用相同同步对象，复制快照后立即释放锁。
    var snapshot = sync(function () {
        return new HashMap(used);
    }, used)();

    var list = [];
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
        list.push({
            conRefId: conRefId,
            conKey: conKey,
            conRef: conRef,
            loginUserName: getLoginUserName(conKey),
            spid: safeSpid(conRef)
        });
    }
    return list;
}

/**
 * 按 conRefId 批量回收连接
 * @param {*} rawIds conRefId 数组或逗号分隔字符串
 * @param {boolean} dryRun 只匹配不执行 freeConnection
 * @param {string} currentUid 当前请求连接的 UID，命中则跳过
 * @return {Object} { requested, matched, freed, skippedSelf, notFound, failed, dryRun }
 */
function freeByConRefIds(rawIds, dryRun, currentUid) {
    var ids = normalizeIds(rawIds);
    if (ids.length === 0) {
        throw new Error("conRefIds 不能为空，示例：?_action=free&conRefIds=12,15");
    }

    var wanted = {};
    var i;
    for (i = 0; i < ids.length; i++) {
        wanted[ids[i]] = true;
    }

    var current = currentUid === null || currentUid === undefined ? "" : String(currentUid);
    var dbManager = MXServer.getMXServer().getDBManager();
    var connections = getUsedConnections();
    var matched = [];
    var freed = [];
    var skippedSelf = [];
    var failed = [];
    var found = {};
    var notFound = [];

    for (i = 0; i < connections.length; i++) {
        var conn = connections[i];
        if (!wanted[conn.conRefId]) {
            continue;
        }
        found[conn.conRefId] = true;
        var info = {
            conRefId: conn.conRefId,
            loginUserName: conn.loginUserName,
            spid: conn.spid
        };
        matched.push(info);

        if (current !== "" && String(conn.conKey.getUID()) === current) {
            skippedSelf.push(info);
            continue;
        }
        if (dryRun) {
            continue;
        }
        try {
            // 递减引用计数并归还连接池；是否提交由 commitOnConnectionFree 决定。
            dbManager.freeConnection(conn.conKey);
            freed.push(info);
        } catch (freeError) {
            failed.push({
                conRefId: conn.conRefId,
                message: getSimpleErrorMessage(freeError)
            });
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
        dryRun: dryRun === true
    };
}

/**
 * 当前脚本连接(或指定 userInfo)的 UID，用于排除当前请求自身连接
 * @param {*} ui userInfo / runAsUserInfo，可为 null
 * @return {string}
 */
function getCurrentUid(ui) {
    try {
        if (ui === null || ui === undefined) {
            return "";
        }
        var key = ui.getConnectionKey().getConKeyLight();
        return key === null || key === undefined ? "" : String(key.getUID());
    } catch (ignored) {
        return "";
    }
}

function normalizeIds(rawIds) {
    var values = [];
    if (rawIds === null || rawIds === undefined) {
        values = [];
    } else if (Array.isArray(rawIds)) {
        values = rawIds;
    } else if (typeof rawIds === "string") {
        values = rawIds.split(",");
    } else {
        values = [rawIds];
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

function getLoginUserName(conKey) {
    try {
        var value = conKey.getLoginUserName();
        return value === null || value === undefined ? "" : String(value);
    } catch (ignored) {
        return "";
    }
}

function safeSpid(conRef) {
    try {
        return conRef === null || conRef === undefined ? null : String(conRef.getSPID());
    } catch (ignored) {
        return null;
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
