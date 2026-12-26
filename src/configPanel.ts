import * as vscode from 'vscode';
import * as fs from 'fs';
import * as path from 'path';
import { createRequire } from 'module';
import { checkResponseHasError, httpRequestToMaximo } from './httpRequest';
import * as envConfig from './envConfig';

// 创建日志输出通道
const logger = vscode.window.createOutputChannel('Maximo Script Helper', { log: true });

// 导出类请求的超时时间（毫秒，1800 秒）。与 httpRequestToMaximo 的默认超时保持一致。
const EXPORT_REQUEST_TIMEOUT_MS = 1800000;

// Maximo API 路径常量

export class ConfigPanel {
  public static currentPanel: ConfigPanel | undefined;
  private static _scheduledHelpPanel: vscode.WebviewPanel | undefined;
  private readonly _panel: vscode.WebviewPanel;
  private _disposables: vscode.Disposable[] = [];
  private readonly _extensionUri: vscode.Uri;

  // 版本警告状态栏（左下角）
  private static _versionStatusBar: vscode.StatusBarItem | undefined;
  private static _versionStatusBarFilePath: string | undefined;
  private static _versionStatusBarTimer: ReturnType<typeof setTimeout> | undefined;

  /**
   * 初始化版本警告状态栏（由 extension.ts 调用）
   */
  public static initVersionStatusBar(context: vscode.ExtensionContext) {
    ConfigPanel._versionStatusBar = vscode.window.createStatusBarItem(
      vscode.StatusBarAlignment.Left,
      100
    );
    ConfigPanel._versionStatusBar.command = 'maximoScript.openVersionWarningFile';
    ConfigPanel._versionStatusBar.tooltip = '点击查看服务器版本脚本';
    context.subscriptions.push(ConfigPanel._versionStatusBar);

    // 注册点击命令：打开服务器版本文件
    const openCmd = vscode.commands.registerCommand('maximoScript.openVersionWarningFile', async () => {
      if (ConfigPanel._versionStatusBarFilePath && fs.existsSync(ConfigPanel._versionStatusBarFilePath)) {
        const doc = await vscode.workspace.openTextDocument(ConfigPanel._versionStatusBarFilePath);
        await vscode.window.showTextDocument(doc, { preview: true });
      }
      ConfigPanel.hideVersionWarning();
    });
    context.subscriptions.push(openCmd);
  }

  /**
   * 在左下角显示版本警告
   */
  public static showVersionWarning(message: string, filePath: string) {
    if (!ConfigPanel._versionStatusBar) { return; }
    // 清除旧的自动隐藏定时器
    if (ConfigPanel._versionStatusBarTimer) {
      clearTimeout(ConfigPanel._versionStatusBarTimer);
    }
    ConfigPanel._versionStatusBarFilePath = filePath;
    ConfigPanel._versionStatusBar.text = `$(warning) ${message}`;
    ConfigPanel._versionStatusBar.backgroundColor = new vscode.ThemeColor('statusBarItem.warningBackground');
    ConfigPanel._versionStatusBar.show();
    // 30 秒后自动隐藏
    ConfigPanel._versionStatusBarTimer = setTimeout(() => {
      ConfigPanel.hideVersionWarning();
    }, 30000);
  }

  /**
   * 隐藏版本警告
   */
  public static hideVersionWarning() {
    if (ConfigPanel._versionStatusBar) {
      ConfigPanel._versionStatusBar.hide();
    }
    if (ConfigPanel._versionStatusBarTimer) {
      clearTimeout(ConfigPanel._versionStatusBarTimer);
      ConfigPanel._versionStatusBarTimer = undefined;
    }
  }

  /**
   * 向 Webview 发送消息（静态方法）
   */
  private static sendMessageToWebview(command: string, data?: any, useHtml: boolean = false) {
    if (ConfigPanel.currentPanel && ConfigPanel.currentPanel._panel) {
      ConfigPanel.currentPanel._panel.webview.postMessage({ command, useHtml, ...data });
    }
  }

  private constructor(panel: vscode.WebviewPanel, extensionUri: vscode.Uri) {
    this._panel = panel;
    this._extensionUri = extensionUri;
    this._panel.webview.html = this._getWebviewContent(extensionUri);
    
    this._panel.onDidDispose(() => this.dispose(), null, this._disposables);
    
    this._panel.webview.onDidReceiveMessage(
      async message => {
        logger.info(`[ConfigPanel] 收到消息: ${message.command}`);
        switch (message.command) {
          case 'webviewReady':
            // React 已准备好，发送初始配置
            this._sendInitialConfig();
            return;
          case 'saveConfig':
            await this._saveConfig(message.data);
            return;
          case 'selectDirectory':
            await this._selectDirectory();
            return;
          case 'testConnection':
            await this._testConnection(message.data);
            return;
          case 'openDebugHelp':
            await this._openDebugHelp();
            return;
          case 'debugManualDeactivate':
            await this._debugManualDeactivate();
            return;
          case 'addJarDirectory':
            await this._addJarDirectory(message.path);
            return;
          case 'removeJarDirectory':
            await this._removeJarDirectory(message.index);
            return;
          case 'selectSingleJar':
            await this._selectSingleJar();
            return;
          case 'addSingleJar':
            await this._addSingleJar(message.path);
            return;
          case 'selectJdk':
            await this._selectJdk();
            return;
          case 'initScripts':
            await this._initScripts();
            return;
          case 'deployScript':
            await this._deploySingleFile(message.filePath);
            return;
          case 'deployDirectory':
            await this._deployDirectory(message.directoryPath, message.recursive);
            return;
          case 'selectFileForDeploy':
            await this._selectFileForDeploy();
            return;
          case 'selectDirectoryForDeploy':
            await this._selectDirectoryForDeploy();
            return;
          case 'selectDeleteJson':
            await this._selectDeleteJson();
            return;
          case 'selectScheduledFilterScript':
            await this._selectScheduledFilterScript(message.taskIndex);
            return;
          case 'testScheduledFilterScript':
            await this._testScheduledFilterScript(message.task, message.taskIndex);
            return;
          case 'selectDirectoryForExtract':
            await this._selectDirectoryForExtract();
            return;
          case 'extractScripts':
            await this._extractScripts(message.directoryPath, message.autoCreateExportDir);
            return;
          case 'selectDirectoryForExtractXml':
            await this._selectDirectoryForExtractXml();
            return;
          case 'extractAppXml':
            await this._extractAppXml(message.directoryPath, message.autoCreateExportDir);
            return;
          case 'queryScripts':
            await this._queryScripts();
            return;
          case 'pullScript':
            await ConfigPanel._pullScript(message.scriptName, message.storagePath);
            return;
          case 'loadLoggerConfig':
            await this._loadLoggerConfig();
            return;
          case 'saveLoggerConfig':
            await this._saveLoggerConfig(message.config);
            return;
          case 'queryLoggerLevel':
            await this._queryLoggerLevel(message.loggers);
            return;
          case 'updateLoggerLevel':
            await this._updateLoggerLevel(message.loggers);
            return;
          case 'confirmClearScripts':
            await this._confirmClearScripts(message.jsonPath);
            return;
          case 'clearScripts':
            await this._clearScripts(message.jsonPath);
            return;
          case 'showWarning':
            vscode.window.showWarningMessage(message.message);
            return;
          case 'showInfo':
            vscode.window.showInformationMessage(message.message);
            return;
          case 'loadEnvironmentConfig':
            // 加载指定环境的配置
            await this._loadEnvironmentConfig(message.envnum);
            return;
          case 'deleteEnvironment':
            // 删除指定环境
            await this._deleteEnvironment(message.envnum);
            return;
          case 'viewUserInfo':
            // 查看用户语言信息
            await this._viewUserInfo(message.data);
            return;
          case 'initProject':
            // 初始化当前项目配置
            await this._initProject();
            return;
          case 'openConfigDir':
            // 打开配置模板目录
            await this._openConfigDir();
            return;
          case 'selectDirectoryForExtractMaxobject':
            await this._selectDirectoryForExtractMaxobject();
            return;
          case 'extractMaxobject':
            await this._extractMaxobject(message.directoryPath, message.autoCreateExportDir);
            return;
          case 'openMaxobjectConfig':
            await this._openMaxobjectConfig();
            return;
          case 'selectDirectoryForExtractMessage':
            await this._selectDirectoryForExtractMessage();
            return;
          case 'extractMessage':
            await this._extractMessages(message.directoryPath, message.autoCreateExportDir);
            return;
          case 'selectDirectoryForExtractDomain':
            await this._selectDirectoryForExtractDomain();
            return;
          case 'extractDomain':
            await this._extractDomains(message.directoryPath, message.autoCreateExportDir);
            return;
          case 'selectDirectoryForExtractCondition':
            await this._selectDirectoryForExtractCondition();
            return;
          case 'extractCondition':
            await this._extractConditions(message.directoryPath, message.where, message.autoCreateExportDir);
            return;
          case 'selectDirectoryForExtractIntObject':
            await this._selectDirectoryForExtractIntObject();
            return;
          case 'extractIntObject':
            await this._extractIntObjects(message.directoryPath, message.where, message.autoCreateExportDir);
            return;
          case 'saveScheduledExportConfig':
            await this._saveScheduledExportConfig(message.config);
            return;
          case 'openScheduledExportConfigFile':
            await this._openScheduledExportConfigFile();
            return;
          case 'openScheduledExportHelp':
            await this._openScheduledExportHelp(message.anchor);
            return;
          case 'loadScheduledExportConfig':
            await this._loadScheduledExportConfig();
            return;
          case 'executeScheduledExport':
            await this._executeScheduledExport(message.config);
            return;
        }
      },
      null,
      this._disposables
    );
  }

  public static createOrShow(extensionUri: vscode.Uri) {
    const column = vscode.window.activeTextEditor
      ? vscode.window.activeTextEditor.viewColumn
      : undefined;

    if (ConfigPanel.currentPanel) {
      ConfigPanel.currentPanel._panel.reveal(column);
      return;
    }

    const panel = vscode.window.createWebviewPanel(
      'maximoScriptConfig',
      'Maximo Script 配置',
      column || vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true
      }
    );

    ConfigPanel.currentPanel = new ConfigPanel(panel, extensionUri);
  }

  /**
   * 生成随机 nonce 用于 CSP
   */
  private _getNonce(): string {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
      text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
  }

private _getWebviewContent(extensionUri: vscode.Uri): string {
    // 使用 React 构建的 Webview
    const scriptUri = this._panel.webview.asWebviewUri(
      vscode.Uri.joinPath(extensionUri, 'dist', 'webview', 'index.js')
    );
    
    const styleUri = this._panel.webview.asWebviewUri(
      vscode.Uri.joinPath(extensionUri, 'dist', 'webview', 'style.css')
    );
    
    const nonce = this._getNonce();
    
    logger.info(`[Webview] Script URI: ${scriptUri.toString()}`);
    logger.info(`[Webview] Style URI: ${styleUri.toString()}`);
    
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src vscode-resource: https: data: blob:; script-src 'nonce-${nonce}' 'unsafe-inline' 'unsafe-eval'; style-src vscode-resource: 'unsafe-inline' https:; font-src vscode-resource: https:;">
  <title>Maximo Script 配置</title>
  <link href="${styleUri}" rel="stylesheet">
</head>
<body>
  <div id="root"></div>
  <script nonce="${nonce}" src="${scriptUri}"></script>
</body>
</html>`;
  }

  /**
   * 加载指定环境的配置
   */
  private async _loadEnvironmentConfig(envnum: string) {
    try {
      const envConfigData = envConfig.findEnvironment(envnum);
      
      if (!envConfigData) {
        logger.warn(`[EnvConfig] 环境配置不存在: ${envnum}`);
        this._panel.webview.postMessage({
          command: 'showMessage',
          type: 'warning',
          text: `环境配置 "${envnum}" 不存在`
        });
        return;
      }
      
      logger.info(`[EnvConfig] 加载环境配置: ${envnum}`);
      
      // 更新 VSCode 配置中的当前环境名称
      const config = vscode.workspace.getConfiguration('maximoScript');
      await config.update('envnum', envnum, vscode.ConfigurationTarget.Global);
      logger.info(`[EnvConfig] 已更新 VSCode 配置 envnum: ${envnum}`);
      
      // 发送环境配置到前端
      this._panel.webview.postMessage({
        command: 'loadEnvironmentConfig',
        data: envConfigData
      });
      
      vscode.window.showInformationMessage(`已加载环境配置: ${envnum}`);
    } catch (error: any) {
      logger.error(`[EnvConfig] 加载环境配置失败: ${error.message}`);
      vscode.window.showErrorMessage(`加载环境配置失败: ${error.message}`);
    }
  }

  private async _deleteEnvironment(envnum: string) {
    try {
      logger.info(`[EnvConfig] 删除环境配置: ${envnum}`);
      
      const deleteResult = envConfig.deleteEnvironment(envnum);
      
      if (deleteResult) {
        logger.info(`[EnvConfig] 环境配置已删除: ${envnum}`);
        
        // 刷新环境列表
        const envNames = envConfig.getEnvironmentNames();
        this._panel.webview.postMessage({
          command: 'updateEnvList',
          envList: envNames
        });
        
        vscode.window.showInformationMessage(`环境配置 "${envnum}" 已删除`);
      } else {
        logger.warn(`[EnvConfig] 环境配置不存在，无法删除: ${envnum}`);
        vscode.window.showWarningMessage(`环境配置 "${envnum}" 不存在`);
      }
    } catch (error: any) {
      logger.error(`[EnvConfig] 删除环境配置失败: ${error.message}`);
      vscode.window.showErrorMessage(`删除环境配置失败: ${error.message}`);
    }
  }

  private async _saveConfig(data: any) {
    try {
      const config = vscode.workspace.getConfiguration('maximoScript');
      
      console.log('[SaveConfig] 开始保存配置...');
      console.log('[SaveConfig] enableHttpLog:', data.enableHttpLog, '类型:', typeof data.enableHttpLog);
      console.log('[SaveConfig] localApiPath:', data.localApiPath);
      console.log('[SaveConfig] scriptStoragePath:', data.scriptStoragePath);
      console.log('[SaveConfig] aliasName:', data.aliasName);
      
      logger.info('[SaveConfig] 开始保存配置...');
      logger.info(`[SaveConfig] enableHttpLog: ${data.enableHttpLog}, 类型: ${typeof data.enableHttpLog}`);
      logger.info(`[SaveConfig] localApiPath: ${data.localApiPath}`);
      logger.info(`[SaveConfig] scriptStoragePath: ${data.scriptStoragePath}`);
      logger.info(`[SaveConfig] aliasName: ${data.aliasName}`);
      
      await config.update('serverUrl', data.serverUrl, vscode.ConfigurationTarget.Global);
      await config.update('authType', data.authType, vscode.ConfigurationTarget.Global);
      await config.update('maxauth', data.maxauth, vscode.ConfigurationTarget.Global);
      await config.update('apiKey', data.apiKey, vscode.ConfigurationTarget.Global);
      await config.update('apiType', data.apiType, vscode.ConfigurationTarget.Global);
      await config.update('version', data.version, vscode.ConfigurationTarget.Global);
      await config.update('completionMode', data.completionMode || 'vscode', vscode.ConfigurationTarget.Global);
      await config.update('localApiPath', data.localApiPath, vscode.ConfigurationTarget.Global);
      await config.update('scriptStoragePath', data.scriptStoragePath, vscode.ConfigurationTarget.Global);
      await config.update('aliasName', data.aliasName || '', vscode.ConfigurationTarget.Global);
      await config.update('exportDirectory', data.exportDirectory || '', vscode.ConfigurationTarget.Global);
      await config.update('exportXmlDirectory', data.exportXmlDirectory || '', vscode.ConfigurationTarget.Global);
      await config.update('envnum', data.envnum || 'default', vscode.ConfigurationTarget.Global);
      await config.update('langcode', data.langcode || '', vscode.ConfigurationTarget.Global);  // 语言代码，空字符串表示未设置
      await config.update('pushXmlAlwaysUseMaxauth', data.pushXmlAlwaysUseMaxauth !== undefined ? data.pushXmlAlwaysUseMaxauth : true, vscode.ConfigurationTarget.Global);  // 推送 XML 时始终使用 MAXAUTH
      await config.update('debugPort', typeof data.debugPort === 'number' ? data.debugPort : 9229, vscode.ConfigurationTarget.Global);  // 脚本调试端口
      await config.update('debugHostname', data.debugHostname || '', vscode.ConfigurationTarget.Global);  // 脚本调试主机名（可选）
      await config.update('autoCreateExportDir', data.autoCreateExportDir !== undefined ? data.autoCreateExportDir : true, vscode.ConfigurationTarget.Global);  // 导出脚本时自动生成目录
      await config.update('exportMaxobjectDirectory', data.exportMaxobjectDirectory || '', vscode.ConfigurationTarget.Global);
      await config.update('maxobjectSimpleMode', data.maxobjectSimpleMode !== undefined ? data.maxobjectSimpleMode : false, vscode.ConfigurationTarget.Global);
      await config.update('enableJSDocParsing', data.enableJSDocParsing, vscode.ConfigurationTarget.Global);
      await config.update('enableTypeInference', data.enableTypeInference, vscode.ConfigurationTarget.Global);
      await config.update('autoGenerateReflectionApi', data.autoGenerateReflectionApi || false, vscode.ConfigurationTarget.Global);
      await config.update('autoGenerateReflectionApiLocal', data.autoGenerateReflectionApiLocal || false, vscode.ConfigurationTarget.Global);
      await config.update('enableHttpLog', Boolean(data.enableHttpLog), vscode.ConfigurationTarget.Global);
      await config.update('jdkPath', data.jdkPath, vscode.ConfigurationTarget.Global);
      await config.update('jarDirectories', data.jarDirectories || [], vscode.ConfigurationTarget.Global);
      await config.update('additionalJars', data.additionalJars || [], vscode.ConfigurationTarget.Global);
      await config.update('extractThreadCount', data.extractThreadCount !== undefined ? data.extractThreadCount : 5, vscode.ConfigurationTarget.Global);
      await config.update('extractXmlThreadCount', data.extractXmlThreadCount !== undefined ? data.extractXmlThreadCount : 5, vscode.ConfigurationTarget.Global);
      await config.update('extractMaxobjectThreadCount', data.extractMaxobjectThreadCount !== undefined ? data.extractMaxobjectThreadCount : 5, vscode.ConfigurationTarget.Global);
      await config.update('extractZipEnabled', data.extractZipEnabled !== undefined ? data.extractZipEnabled : false, vscode.ConfigurationTarget.Global);
      await config.update('extractXmlZipEnabled', data.extractXmlZipEnabled !== undefined ? data.extractXmlZipEnabled : false, vscode.ConfigurationTarget.Global);
      await config.update('extractXmlIgnoreMetadata', data.extractXmlIgnoreMetadata !== undefined ? data.extractXmlIgnoreMetadata : false, vscode.ConfigurationTarget.Global);
      await config.update('extractXmlExportMafZip', data.extractXmlExportMafZip !== undefined ? data.extractXmlExportMafZip : false, vscode.ConfigurationTarget.Global);
      await config.update('pullAppXmlIgnoreMetadata', data.pullAppXmlIgnoreMetadata !== undefined ? data.pullAppXmlIgnoreMetadata : false, vscode.ConfigurationTarget.Global);
      await config.update('extractMaxobjectZipEnabled', data.extractMaxobjectZipEnabled !== undefined ? data.extractMaxobjectZipEnabled : false, vscode.ConfigurationTarget.Global);
      await config.update('exportMessageDirectory', data.exportMessageDirectory || '', vscode.ConfigurationTarget.Global);
      await config.update('exportMessageThreadCount', data.exportMessageThreadCount !== undefined ? data.exportMessageThreadCount : 5, vscode.ConfigurationTarget.Global);
      await config.update('exportMessageZipEnabled', data.exportMessageZipEnabled !== undefined ? data.exportMessageZipEnabled : true, vscode.ConfigurationTarget.Global);
      await config.update('exportMessagePageSize', data.exportMessagePageSize !== undefined ? data.exportMessagePageSize : 5000, vscode.ConfigurationTarget.Global);
      await config.update('exportMessageIgnoreDefVal', data.exportMessageIgnoreDefVal !== undefined ? data.exportMessageIgnoreDefVal : false, vscode.ConfigurationTarget.Global);
      await config.update('exportDomainDirectory', data.exportDomainDirectory || '', vscode.ConfigurationTarget.Global);
      await config.update('exportConditionDirectory', data.exportConditionDirectory || '', vscode.ConfigurationTarget.Global);
      await config.update('exportConditionWhere', data.exportConditionWhere !== undefined && data.exportConditionWhere !== '' ? data.exportConditionWhere : '1=1', vscode.ConfigurationTarget.Global);
      await config.update('exportDomainThreadCount', data.exportDomainThreadCount !== undefined ? data.exportDomainThreadCount : 5, vscode.ConfigurationTarget.Global);
      await config.update('exportDomainZipEnabled', data.exportDomainZipEnabled !== undefined ? data.exportDomainZipEnabled : true, vscode.ConfigurationTarget.Global);
      await config.update('exportDomainPageSize', data.exportDomainPageSize !== undefined ? data.exportDomainPageSize : 50000, vscode.ConfigurationTarget.Global);
      await config.update('exportDomainIgnoreDefVal', data.exportDomainIgnoreDefVal !== undefined ? data.exportDomainIgnoreDefVal : false, vscode.ConfigurationTarget.Global);
      await config.update('exportIntObjectDirectory', data.exportIntObjectDirectory || '', vscode.ConfigurationTarget.Global);
      await config.update('exportIntObjectWhere', data.exportIntObjectWhere !== undefined && data.exportIntObjectWhere !== '' ? data.exportIntObjectWhere : '1=1', vscode.ConfigurationTarget.Global);
      await config.update('exportIntObjectIgnoreDefVal', data.exportIntObjectIgnoreDefVal !== undefined ? data.exportIntObjectIgnoreDefVal : false, vscode.ConfigurationTarget.Global);
      await config.update('exportIntObjectZipEnabled', data.exportIntObjectZipEnabled !== undefined ? data.exportIntObjectZipEnabled : true, vscode.ConfigurationTarget.Global);
      await config.update('scheduledExportBaseDir', data.scheduledExportBaseDir || '', vscode.ConfigurationTarget.Global);
      
      // 验证保存结果
      const savedValue = config.get('enableHttpLog', false);
      const savedLocalApiPath = config.get('localApiPath', '');
      const savedScriptStoragePath = config.get('scriptStoragePath', 'masscript');
      console.log('[SaveConfig] 保存后读取 enableHttpLog:', savedValue);
      console.log('[SaveConfig] 保存后读取 localApiPath:', savedLocalApiPath);
      console.log('[SaveConfig] 保存后读取 scriptStoragePath:', savedScriptStoragePath);
      logger.info(`[SaveConfig] 保存后读取 enableHttpLog: ${savedValue}`);
      logger.info(`[SaveConfig] 保存后读取 localApiPath: ${savedLocalApiPath}`);
      logger.info(`[SaveConfig] 保存后读取 scriptStoragePath: ${savedScriptStoragePath}`);
      
      // 保存环境配置到 envs.json
      const envnum = data.envnum || 'default';
      const environmentConfig: envConfig.EnvironmentConfig = {
        envnum: envnum,
        serverUrl: data.serverUrl,
        authType: data.authType,
        maxauth: data.maxauth,
        apiKey: data.apiKey,
        apiType: data.apiType,
        version: data.version,
        langcode: data.langcode || '',  // 语言代码，空字符串表示未设置
        pushXmlAlwaysUseMaxauth: data.pushXmlAlwaysUseMaxauth !== undefined ? data.pushXmlAlwaysUseMaxauth : true,  // 推送 XML 时始终使用 MAXAUTH
        debugPort: typeof data.debugPort === 'number' ? data.debugPort : 9229,  // 脚本调试端口
        debugHostname: data.debugHostname || '',  // 脚本调试主机名（可选），留空按服务器地址解析
        envHidden: data.envHidden === true  // 隐藏环境：多环境推送 / 导入到多个环境不显示
      };
      
      const saveResult = envConfig.upsertEnvironment(environmentConfig);
      if (saveResult) {
        logger.info(`[EnvConfig] 环境配置已保存到 envs.json: ${envnum}`);
        
        // 刷新环境列表
        const envNames = envConfig.getEnvironmentNames();
        this._panel.webview.postMessage({
          command: 'updateEnvList',
          envList: envNames
        });
      } else {
        logger.error(`[EnvConfig] 保存环境配置失败: ${envnum}`);
      }
      
      vscode.window.showInformationMessage('配置已保存');
    } catch (error: any) {
      console.error('[SaveConfig] 保存配置失败:', error);
      logger.error(`[SaveConfig] 保存配置失败: ${error.message}`);
      vscode.window.showErrorMessage(`保存配置失败: ${error.message}`);
    }
  }

  private async _selectDirectory() {
    const result = await vscode.window.showOpenDialog({
      canSelectFolders: true,
      canSelectFiles: false,
      canSelectMany: false,
      openLabel: '选择API数据目录',
      title: '选择包含JSON API反射数据的目录'
    });

    if (result && result.length > 0) {
      const selectedPath = result[0].fsPath;
      // 向webview发送选中的路径
      this._panel.webview.postMessage({
        command: 'setDirectoryPath',
        path: selectedPath
      });
    }
  }

  /**
   * 渲染 JAR 目录列表
   */
  private _renderJarDirectories(directories: string[]): string {
    if (!directories || directories.length === 0) {
      return '<div style="color: var(--vscode-descriptionForeground); font-style: italic;">暂无配置的 JAR 目录</div>';
    }
    
    return directories.map((dir, index) => `
      <div style="display: flex; justify-content: space-between; align-items: center; padding: 5px 0; border-bottom: 1px solid var(--vscode-panel-border);">
        <span style="flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${dir}">${dir}</span>
        <button onclick="removeJarDir(${index})" style="margin-left: 10px; padding: 2px 8px; cursor: pointer;">❌ 删除</button>
      </div>
    `).join('');
  }

  private async _debugManualDeactivate(): Promise<void> {
    try {
      const config = vscode.workspace.getConfiguration('maximoScript');
      const envnum = String(config.get('envnum') || 'default');
      const envData = envConfig.findEnvironment(envnum);
      const serverUrl = (envData && envData.serverUrl) || config.get<string>('serverUrl', '');
      const authType = (envData && envData.authType) || config.get<string>('authType', 'maxauth');
      const maxauth = (envData && envData.maxauth) || config.get<string>('maxauth', '');
      const apiKey = (envData && envData.apiKey) || config.get<string>('apiKey', '');
      const apiType = (envData && envData.apiType) || config.get<string>('apiType', 'oslc');
      const langcode = (envData && envData.langcode) || config.get<string>('langcode', '');

      if (!serverUrl) {
        vscode.window.showWarningMessage('未配置服务器地址，无法调用调试接口');
        return;
      }
      logger.info('[DebugManualDeactivate] POST script/SKS.AUTOSCRIPT.DEBUG {deactivate:true}');
      const res = await httpRequestToMaximo({
        method: 'POST',
        url: 'script/SKS.AUTOSCRIPT.DEBUG',
        data: { deactivate: true },
        serverUrl: serverUrl,
        authTypeIn: authType,
        maxauth: maxauth,
        apiKey: apiKey,
        apiType: apiType,
        langcode: langcode,
        timeout: 30000,
        logger: logger
      });
      const body = res && res.data ? res.data : {};
      if (body.status === 'success') {
        vscode.window.showInformationMessage('调试驱动已停用: ' + JSON.stringify(body));
      } else {
        vscode.window.showErrorMessage('停用失败: ' + JSON.stringify(body));
      }
      logger.info('[DebugManualDeactivate] 响应: ' + JSON.stringify(body));
    } catch (error) {
      const err: any = error;
      const msg = err && err.message ? err.message : String(err);
      logger.error('[DebugManualDeactivate] 调用失败: ' + msg);
      vscode.window.showErrorMessage('手动停用调试驱动失败: ' + msg);
    }
  }

  private async _openDebugHelp(): Promise<void> {
    try {
      const docPath = path.join(this._extensionUri.fsPath, '脚本调试说明文档.md');
      if (!fs.existsSync(docPath)) {
        vscode.window.showWarningMessage('找不到说明文档: ' + docPath);
        return;
      }
      const doc = await vscode.workspace.openTextDocument(docPath);
      await vscode.window.showTextDocument(doc);
    } catch (error) {
      logger.error('[openDebugHelp] 打开说明文档失败: ' + error);
      vscode.window.showErrorMessage('打开说明文档失败: ' + error);
    }
  }

  private async _testConnection(data: { serverUrl: string; authType: string; apiType: string; maxauth: string; apiKey: string }) {
    try {
      console.log('[TestConnection] 收到测试连接请求');
      console.log('[TestConnection] 数据:', JSON.stringify(data, null, 2));
      
      logger.info('[TestConnection] 收到测试连接请求');
      logger.info(`[TestConnection] 服务器: ${data.serverUrl}`);
      logger.info(`[TestConnection] 认证类型: ${data.authType}, 接口类型: ${data.apiType}`);
      
      // 先保存配置,没点保存按钮的话,测试使用的会是以前的配置信息
      //先直接保存
      const config = require('vscode').workspace.getConfiguration('maximoScript');
      await config.update('serverUrl', data.serverUrl, require('vscode').ConfigurationTarget.Global);
      await config.update('authType', data.authType, require('vscode').ConfigurationTarget.Global);
      await config.update('maxauth', data.maxauth, require('vscode').ConfigurationTarget.Global);
      await config.update('apiKey', data.apiKey, require('vscode').ConfigurationTarget.Global);
      await config.update('apiType', data.apiType, require('vscode').ConfigurationTarget.Global);
      
      console.log(`[TestConnection] 开始测试连接...`);
      console.log(`[TestConnection] 认证类型: ${data.authType}, 接口类型: ${data.apiType}`);
      
      logger.info('[TestConnection] 开始发送 HTTP 请求...');
      
      // 使用全局 httpRequestToMaximo 方法（会从配置中读取）
      const { httpRequestToMaximo, clearJSESSIONID } = require('./extension');
      
      // 先清除 Cookie，避免使用旧的会话信息
      clearJSESSIONID();
      logger.info('[TestConnection] 已清除 JSESSIONID Cookie');
      
      // 构建请求 URL - 使用 SKS_CURRENT_USER_INFO 接口
      const userInfoUrl = `script/SKS_CURRENT_USER_INFO`;
      
      // 构建请求头
      const headers: Record<string, string> = {
        'Accept': '*/*',
        'x-method-override': 'GET'
      };
      
      // 添加认证信息
      if (data.authType === 'maxauth' && data.maxauth) {
        headers['MAXAUTH'] = data.maxauth;
      } else if (data.authType === 'apikey' && data.apiKey) {
        headers['apiKey'] = data.apiKey;
      }
      
      logger.info(`[TestConnection] 请求 URL: ${userInfoUrl}`);
      
      // 发送请求
      const response = await httpRequestToMaximo({
        method: 'POST',
        url: userInfoUrl,
        headers: headers,
        serverUrl: data.serverUrl,
        authTypeIn: data.authType,
        maxauth: data.maxauth,
        apiKey: data.apiKey,
        logger: logger
      });
      
      // 检查响应
      if (response.status === 200 && response.data) {
        const responseData = response.data;
        
        // 检查响应状态
        if (responseData.status !== 'success') {
          throw new Error(responseData.message || '获取用户信息失败');
        }
        
        // 解析用户信息
        const userInfo = responseData.data?.userInfo;
        if (!userInfo) {
          throw new Error('未找到用户信息');
        }
        
        const userName = userInfo.userName || 'N/A';
        const displayName = userInfo.displayname || '未知用户';
        const personId = userInfo.personId || 'N/A';
        const langcode = userInfo.langcode || 'N/A';
        const locale = userInfo.locale || 'N/A';
        
        // 构建显示信息
        let resultText = `✅ 连接成功！<br/><br/>`;
        resultText += `<strong>用户:</strong> ${displayName} (${userName})<br/>`;
        resultText += `<strong>人员ID:</strong> ${personId}<br/>`;
        resultText += `<strong>语言代码:</strong> <span style="color: #4ec9b0;">${langcode}</span><br/>`;
        resultText += `<strong>区域设置:</strong> ${locale}<br/>`;
        resultText += `<br/>接口类型: ${data.apiType === 'oslc' ? 'OSLC' : 'REST'}, 认证方式: ${data.authType === 'maxauth' ? 'MAXAUTH' : 'API Key'}`;
        
        // 发送成功结果到 webview
        this._panel.webview.postMessage({
          command: 'connectionResult',
          type: 'success',
          text: resultText
        });
        
        console.log(`[TestConnection] ✅ 连接成功: ${displayName} (${userName})`);
        logger.info(`[TestConnection] ✅ 连接成功: ${displayName} (${userName}), 语言: ${langcode}`);
      } else {
        throw new Error(`HTTP ${response.status}: 未知错误`);
      }
    } catch (error: any) {
      let errorMessage = '连接失败';
      
      if (error.response) {
        // 服务器返回错误状态码
        errorMessage = `HTTP ${error.response.status}: ${error.response.statusText}`;
        if (error.response.data && error.response.data.errorMsg) {
          errorMessage += `<br/>详情: ${error.response.data.errorMsg}`;
        }
      } else if (error.request) {
        // 请求已发送但没有收到响应
        errorMessage = '无法连接到服务器，请检查网络和服务器地址';
      } else {
        // 其他错误
        errorMessage = error.message || '未知错误';
      }
      
      // 发送错误结果到 webview
      this._panel.webview.postMessage({
        command: 'connectionResult',
        type: 'error',
        text: errorMessage
      });
      
      console.error('[TestConnection] ❌ 连接失败:', error.message);
      logger.error(`[TestConnection] ❌ 连接失败: ${error.message}`);
    }
  }

  /**
   * 添加 JAR 目录
   */
  private async _addJarDirectory(path: string) {
    const config = vscode.workspace.getConfiguration('maximoScript');
    const currentDirs = config.get('jarDirectories', []) as string[];
    
    // 检查是否已存在
    if (currentDirs.includes(path)) {
      vscode.window.showWarningMessage('该目录已存在');
      return;
    }
    
    // 添加新目录
    const newDirs = [...currentDirs, path];
    await config.update('jarDirectories', newDirs, vscode.ConfigurationTarget.Global);
    
    logger.info(`[ConfigPanel] 已添加 JAR 目录: ${path}`);
    
    // 重新发送完整配置以更新 UI
    this._sendInitialConfig();
    
    vscode.window.showInformationMessage(`已添加 JAR 目录: ${path}`);
  }

  /**
   * 删除 JAR 目录
   */
  private async _removeJarDirectory(index: number) {
    const config = vscode.workspace.getConfiguration('maximoScript');
    const currentDirs = config.get('jarDirectories', []) as string[];
    
    if (index < 0 || index >= currentDirs.length) {
      return;
    }
    
    // 删除指定索引的目录
    const newDirs = currentDirs.filter((_, i) => i !== index);
    await config.update('jarDirectories', newDirs, vscode.ConfigurationTarget.Global);
    
    logger.info(`[ConfigPanel] 已删除 JAR 目录 (索引: ${index})`);
    
    // 重新发送完整配置以更新 UI
    this._sendInitialConfig();
    
    vscode.window.showInformationMessage('已删除 JAR 目录');
  }

  /**
   * 选择单个 JAR 文件
   */
  private async _selectSingleJar() {
    const result = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      filters: {
        'JAR Files': ['jar']
      },
      openLabel: '选择 JAR 文件'
    });

    if (result && result.length > 0) {
      const jarPath = result[0].fsPath;
      this._panel.webview.postMessage({
        command: 'setSingleJarPath',
        path: jarPath
      });
    }
  }

  /**
   * 添加单个 JAR 文件
   */
  private async _addSingleJar(jarPath: string) {
    const config = vscode.workspace.getConfiguration('maximoScript');
    const currentJars = config.get('additionalJars', []) as string[];
    
    // 检查是否已存在
    if (currentJars.includes(jarPath)) {
      vscode.window.showWarningMessage('该 JAR 文件已存在');
      return;
    }
    
    // 添加新 JAR 文件
    const newJars = [...currentJars, jarPath];
    await config.update('additionalJars', newJars, vscode.ConfigurationTarget.Global);
    
    logger.info(`[ConfigPanel] 已添加 JAR 文件: ${jarPath}`);
    
    // 重新发送完整配置以更新 UI
    this._sendInitialConfig();
    
    vscode.window.showInformationMessage(`已添加 JAR 文件: ${jarPath}`);
  }

  /**
   * 选择 JDK 路径
   */
  private async _selectJdk() {
    const result = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: '选择 JDK 安装目录'
    });

    if (result && result.length > 0) {
      const jdkPath = result[0].fsPath;
      this._panel.webview.postMessage({
        command: 'setJdkPath',
        path: jdkPath
      });
    }
  }

  /**
   * 发送初始配置数据到 Webview
   */
  private _sendInitialConfig() {
    const config = vscode.workspace.getConfiguration('maximoScript');
    
    // 加载环境列表
    const envNames = envConfig.getEnvironmentNames();
    const currentEnvnum = config.get('envnum', 'default');
    
    // 尝试从 envs.json 加载当前环境的配置
    let initialConfigData: any = {
      serverUrl: config.get('serverUrl', ''),
      authType: config.get('authType', 'maxauth'),
      maxauth: config.get('maxauth', ''),
      apiKey: config.get('apiKey', ''),
      apiType: config.get('apiType', 'oslc'),
      version: config.get('version', '7.6'),
      completionMode: config.get('completionMode', 'vscode'),
      localApiPath: config.get('localApiPath', ''),
      scriptStoragePath: config.get('scriptStoragePath', 'masscript'),
      aliasName: config.get('aliasName', ''),
      exportDirectory: config.get('exportDirectory', ''),
      exportXmlDirectory: config.get('exportXmlDirectory', ''),
      enableJSDocParsing: config.get('enableJSDocParsing', true),
      enableTypeInference: config.get('enableTypeInference', true),
      autoGenerateReflectionApi: config.get('autoGenerateReflectionApi', false),
      autoGenerateReflectionApiLocal: config.get('autoGenerateReflectionApiLocal', false),
      enableHttpLog: config.get('enableHttpLog', false),
      jdkPath: config.get('jdkPath', ''),
      jarDirectories: config.get('jarDirectories', []),
      additionalJars: config.get('additionalJars', []),
      envnum: currentEnvnum,
      envList: envNames,
      langcode: config.get('langcode', ''),  // 语言代码，空字符串表示未设置
      pushXmlAlwaysUseMaxauth: config.get('pushXmlAlwaysUseMaxauth', true),  // 推送 XML 时始终使用 MAXAUTH，默认为 true
      debugPort: config.get('debugPort', 9229),  // 脚本调试端口，默认 9229
      debugHostname: config.get('debugHostname', ''),  // 脚本调试主机名（可选），留空按服务器地址解析
      autoCreateExportDir: config.get('autoCreateExportDir', true),  // 导出脚本时自动生成目录，默认为 true
      exportMaxobjectDirectory: config.get('exportMaxobjectDirectory', ''),
      maxobjectSimpleMode: config.get('maxobjectSimpleMode', false),
      extractThreadCount: config.get('extractThreadCount', 5),
      extractXmlThreadCount: config.get('extractXmlThreadCount', 5),
      extractMaxobjectThreadCount: config.get('extractMaxobjectThreadCount', 5),
      extractZipEnabled: config.get('extractZipEnabled', false),
      extractXmlZipEnabled: config.get('extractXmlZipEnabled', false),
            extractXmlIgnoreMetadata: config.get('extractXmlIgnoreMetadata', false),
            extractXmlExportMafZip: config.get('extractXmlExportMafZip', false),
            pullAppXmlIgnoreMetadata: config.get('pullAppXmlIgnoreMetadata', false),
      extractMaxobjectZipEnabled: config.get('extractMaxobjectZipEnabled', false),
      exportMessageDirectory: config.get('exportMessageDirectory', ''),
      exportMessageThreadCount: config.get('exportMessageThreadCount', 5),
      exportMessageZipEnabled: config.get('exportMessageZipEnabled', true),
      exportMessagePageSize: config.get('exportMessagePageSize', 5000),
      exportMessageIgnoreDefVal: config.get('exportMessageIgnoreDefVal', false),
      exportDomainDirectory: config.get('exportDomainDirectory', ''),
      exportConditionDirectory: config.get('exportConditionDirectory', ''),
      exportConditionWhere: config.get('exportConditionWhere', '1=1'),
      exportDomainThreadCount: config.get('exportDomainThreadCount', 5),
      exportDomainZipEnabled: config.get('exportDomainZipEnabled', true),
      exportDomainPageSize: config.get('exportDomainPageSize', 50000),
      exportDomainIgnoreDefVal: config.get('exportDomainIgnoreDefVal', false),
      exportIntObjectDirectory: config.get('exportIntObjectDirectory', ''),
      exportIntObjectWhere: config.get('exportIntObjectWhere', '1=1'),
      exportIntObjectIgnoreDefVal: config.get('exportIntObjectIgnoreDefVal', false),
      exportIntObjectZipEnabled: config.get('exportIntObjectZipEnabled', true),
      scheduledExportBaseDir: config.get('scheduledExportBaseDir', ''),
      // 插件版本号（读取 package.json 的 version，供前端"关于"页显示）
      extensionVersion: vscode.extensions.getExtension('shoukaiseki.maximo-script-helper')?.packageJSON?.version || '1.0.0'
    };
    
    // 如果当前环境存在于 envs.json 中，使用该环境的配置
    const envConfigData = envConfig.findEnvironment(currentEnvnum);
    if (envConfigData) {
      logger.info(`[ConfigPanel] 从 envs.json 加载环境配置: ${currentEnvnum}`);
      initialConfigData = {
        ...initialConfigData,
        serverUrl: envConfigData.serverUrl || initialConfigData.serverUrl,
        authType: envConfigData.authType || initialConfigData.authType,
        maxauth: envConfigData.maxauth || initialConfigData.maxauth,
        apiKey: envConfigData.apiKey || initialConfigData.apiKey,
        apiType: envConfigData.apiType || initialConfigData.apiType,
        version: envConfigData.version || initialConfigData.version,
        langcode: envConfigData.langcode || '',  // 语言代码，空字符串表示未设置
        pushXmlAlwaysUseMaxauth: envConfigData.pushXmlAlwaysUseMaxauth !== undefined ? envConfigData.pushXmlAlwaysUseMaxauth : true,  // 推送 XML 时始终使用 MAXAUTH，默认为 true
        debugPort: envConfigData.debugPort !== undefined ? envConfigData.debugPort : initialConfigData.debugPort,  // 脚本调试端口
        debugHostname: envConfigData.debugHostname !== undefined ? envConfigData.debugHostname : initialConfigData.debugHostname  // 脚本调试主机名（可选）
      };
    } else {
      logger.info(`[ConfigPanel] 环境配置不存在，使用 VSCode 配置: ${currentEnvnum}`);
    }
    
    logger.info(`[ConfigPanel] 发送初始配置到 Webview (当前环境: ${currentEnvnum}, 环境列表: ${envNames.length}个)`);
    
    this._panel.webview.postMessage({
      command: 'loadConfig',
      data: initialConfigData
    });
  }

  /**
   * 选择要部署的文件
   */
  private async _selectFileForDeploy() {
    const result = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      filters: {
        'JSON Files': ['json']
      },
      openLabel: '选择脚本配置文件'
    });

    if (result && result.length > 0) {
      this._panel.webview.postMessage({
        command: 'setDeployFilePath',
        path: result[0].fsPath
      });
    }
  }

  /**
   * 选择要部署的目录
   */
  private async _selectDirectoryForDeploy() {
    const result = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: '选择脚本目录'
    });

    if (result && result.length > 0) {
      this._panel.webview.postMessage({
        command: 'setDeployDirectoryPath',
        path: result[0].fsPath
      });
    }
  }

  /**
   * 选择计划导出任务的过滤脚本
   */
  private async _selectScheduledFilterScript(taskIndex: number) {
    const result = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      filters: {
        'JavaScript Files': ['js', 'cjs']
      },
      openLabel: '选择过滤脚本'
    });

    if (result && result.length > 0) {
      this._panel.webview.postMessage({
        command: 'setScheduledTaskFilterScript',
        taskIndex,
        path: result[0].fsPath
      });
    }
  }

  /**
   * 选择删除脚本的 JSON 文件
   */
  private async _selectDeleteJson() {
    logger.info('[SelectDeleteJson] 开始选择 JSON 文件');
    
    const result = await vscode.window.showOpenDialog({
      canSelectFiles: true,
      canSelectFolders: false,
      canSelectMany: false,
      filters: {
        'JSON Files': ['json']
      },
      openLabel: '选择脚本列表 JSON 文件'
    });

    if (result && result.length > 0) {
      const selectedPath = result[0].fsPath;
      logger.info(`[SelectDeleteJson] 已选择文件: ${selectedPath}`);
      
      this._panel.webview.postMessage({
        command: 'setDeleteJsonPath',
        path: selectedPath
      });
      
      logger.info('[SelectDeleteJson] 已发送 setDeleteJsonPath 消息到 Webview');
    } else {
      logger.info('[SelectDeleteJson] 用户取消了选择');
    }
  }

  /**
   * 确认清除脚本
   */
  private async _confirmClearScripts(jsonPath: string) {
    const result = await vscode.window.showWarningMessage(
      '⚠️ 警告：此操作将删除服务器上指定的 Maximo 脚本！\n\n此操作不可恢复，确定要继续吗？',
      { modal: true },
      '确定',
      '取消'
    );
    
    if (result === '确定') {
      // 用户点击了确定，通知前端执行清除操作，同时传递 jsonPath
      this._panel.webview.postMessage({
        command: 'executeClearScripts',
        jsonPath: jsonPath
      });
    }
  }

  /**
   * 向工具箱输出日志
   */
  private _sendToolboxOutput(text: string) {
    this._panel.webview.postMessage({
      command: 'updateToolboxOutput',
      text: text
    });
  }

  /**
   * 通用的脚本部署方法（先查后改）
   * @param customFields 自定义字段对象，包含 autoscript、description、source 等
   * @returns 是否成功
   */
  /**
   * 保存脚本历史记录
   */
  private async _saveScriptHistory(
    autoscript: string,
    source: string,
    serverUrl: string,
    authType: string,
    maxauth: string,
    apiKey: string,
    aliasName: string,
    scriptStoragePath: string
  ): Promise<void> {
    try {
      // 获取工作区根目录
      const workspaceFolders = vscode.workspace.workspaceFolders;
      if (!workspaceFolders || workspaceFolders.length === 0) {
        logger.warn('[_saveScriptHistory] 未打开工作区，跳过版本管理');
        return;
      }

      const workspaceRoot = workspaceFolders[0].uri.fsPath;
      const jsonFilePath = path.join(workspaceRoot, scriptStoragePath || 'masscript', `${autoscript}.json`);

      let version = '1.0.1'; // 默认版本

      logger.debug(`[_saveScriptHistory] 正在检查 JSON 文件: ${jsonFilePath}`);
      // 检查 JSON 文件是否存在
      if (fs.existsSync(jsonFilePath)) {
        logger.debug(`[_saveScriptHistory] JSON 文件存在，正在读取: ${jsonFilePath}`);
        try {
          const fileContent = fs.readFileSync(jsonFilePath, 'utf-8');
          const jsonData = JSON.parse(fileContent);
          
          if (jsonData.version) {
            // 解析版本号，尝试递增最后一位
            const versionParts = jsonData.version.split('.');
            const lastPart = versionParts[versionParts.length - 1];
            
            // 检查最后一部分是否是数字
            if (/^\d+$/.test(lastPart)) {
              const newLastPart = parseInt(lastPart) + 1;
              versionParts[versionParts.length - 1] = newLastPart.toString();
              version = versionParts.join('.');
              
              // 更新 JSON 文件中的版本号
              jsonData.version = version;
              fs.writeFileSync(jsonFilePath, JSON.stringify(jsonData, null, 2), 'utf-8');
              logger.info(`[_saveScriptHistory] 版本号已更新: ${jsonData.version} -> ${version}`);
            } else {
              version = jsonData.version;
              logger.info(`[_saveScriptHistory] 版本号最后一位不是数字，使用原版本: ${version}`);
            }
          }
        } catch (parseError: any) {
          logger.error(`[_saveScriptHistory] 解析 JSON 文件失败: ${parseError.message}`);
        }
      }

      // 获取本机主机名
      const hostname = require('os').hostname();

      // 调用保存历史记录 API
      const historyUrl = `${serverUrl}/api/script/SKS_AUTOSCRIPT_HISTORY_SAVE`;
      const historyResult = await httpRequestToMaximo({
        url: historyUrl,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authType === 'maxauth' ? { 'MAXAUTH': maxauth } : { 'apiKey': apiKey })
        },
        data: {
          source: source,
          autoscript: autoscript,
          version: version,
          aliasname: aliasName || '',
          hostname: hostname
        }
      });

      if (historyResult.status === 200) {
        logger.info(`[_saveScriptHistory] 历史记录保存成功: ${autoscript} v${version}`);
      } else {
        logger.error(`[_saveScriptHistory] 历史记录保存失败: ${historyResult.status}`);
      }
    } catch (error: any) {
      logger.error(`[_saveScriptHistory] 保存历史记录异常: ${error.message}`);
      throw error; // 重新抛出，让调用者处理
    }
  }


  public static async checkConfig() {
      // 从配置中读取服务器信息
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const authType = config.get<string>('authType', 'maxauth');
      const maxauth = config.get<string>('maxauth', '');
      const apiKey = config.get<string>('apiKey', '');
      const aliasName = config.get<string>('aliasName', '');
      const scriptStoragePath = config.get<string>('scriptStoragePath', 'masscript');
      
      if (!serverUrl) {
        logger.error('[checkConfig] 服务器地址未配置');
        return false;
      }
      
      if (authType === 'maxauth' && !maxauth) {
        logger.error('[checkConfig] MAXAUTH 未配置');
        return false;
      }
      
      if (authType === 'apikey' && !apiKey) {
        logger.error('[checkConfig] API Key 未配置');
        return false;
      }
      return true;
  }

  /**
   * 推送脚本到 Maximo（公共静态方法,供 extension.ts 调用）
   * @returns { success: boolean, errorMessage?: string }
   */
  public static async pushScriptToMaximo(
    autoscript: string,
    source: string,
    logger: vscode.LogOutputChannel,
    filePath?: string  // 可选：脚本文件的完整路径
  ): Promise<{ success: boolean; errorMessage?: string }> {
    logger.debug(`[pushScriptToMaximo] ------------------- 开始推送脚本: ${autoscript} -------------------`);
    try {
      if (!autoscript || !source) {
        const errorMsg = '[_deployScript] autoscript, source 缺少必要参数';
        logger.error(errorMsg);
        ConfigPanel.sendMessageToWebview('pushScriptError', { error: errorMsg });
        return { success: false, errorMessage: errorMsg };
      }
      // 从配置中读取服务器信息
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const authType = config.get<string>('authType', 'maxauth');
      const maxauth = config.get<string>('maxauth', '');
      const apiKey = config.get<string>('apiKey', '');
      const aliasName = config.get<string>('aliasName', '');
      const scriptStoragePath = config.get<string>('scriptStoragePath', 'masscript');
      
      if(!this.checkConfig()){
        const errorMsg = '配置不完整，请先在配置面板中设置服务器信息';
        logger.error(errorMsg);
        ConfigPanel.sendMessageToWebview('pushScriptError', { error: errorMsg });
        return { success: false, errorMessage: errorMsg };
      }

      // 步骤0: 推送前版本检查 - 对比服务器版本与本地版本
      try {
        logger.info(`[pushScriptToMaximo] 正在检查服务器版本: ${autoscript}`);
        
        // 调用 SKS_GET_AUTOSCRIPTINFOBYNAME 获取服务器脚本信息
        const metadataUrl = `script/SKS_GET_AUTOSCRIPTINFOBYNAME`;
        const metadataResult = await httpRequestToMaximo({
          url: metadataUrl,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          data: { 'AUTOSCRIPT': autoscript }
        });

        if (metadataResult.status === 200 && metadataResult.data) {
          let serverMetadata: any;
          try {
            serverMetadata = typeof metadataResult.data === 'string' ? JSON.parse(metadataResult.data) : metadataResult.data;
          } catch (parseErr) {
            logger.warn(`[pushScriptToMaximo] 解析服务器元数据失败: ${parseErr}`);
          }

          if (serverMetadata && serverMetadata.code === 200 && serverMetadata.data) {
            const serverVersion = serverMetadata.data.version || '';
            
            // 读取本地版本号
            let localVersion = '';
            let jsonFilePath: string;
            if (filePath) {
              const fileDir = path.dirname(filePath);
              jsonFilePath = path.join(fileDir, `${autoscript}.json`);
            } else {
              const workspaceFolders = vscode.workspace.workspaceFolders;
              if (workspaceFolders && workspaceFolders.length > 0) {
                jsonFilePath = path.join(workspaceFolders[0].uri.fsPath, scriptStoragePath || 'masscript', `${autoscript}.json`);
              } else {
                jsonFilePath = '';
              }
            }
            
            if (jsonFilePath && fs.existsSync(jsonFilePath)) {
              try {
                const localJson = JSON.parse(fs.readFileSync(jsonFilePath, 'utf-8'));
                localVersion = localJson.version || '';
              } catch (e) {
                logger.warn(`[pushScriptToMaximo] 读取本地 JSON 文件失败: ${e}`);
              }
            }

            logger.info(`[pushScriptToMaximo] 版本对比 - 服务器: ${serverVersion || '(无)'}, 本地: ${localVersion || '(无)'}`);

            // 比较版本号
            if (serverVersion && ConfigPanel._compareVersions(serverVersion, localVersion) > 0) {
              logger.info(`[pushScriptToMaximo] ⚠️ 服务器版本 (${serverVersion}) 高于本地版本 (${localVersion || '无'})`);

              // 拉取服务器脚本源代码
              const exportUrl = `script/SKS_EXP_AUTOSCRIPTBYNAME`;
              const exportResult = await httpRequestToMaximo({
                url: exportUrl,
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                data: { 'AUTOSCRIPT': autoscript }
              });

              if (exportResult.status === 200 && exportResult.data) {
                const serverSourceCode = typeof exportResult.data === 'string' ? exportResult.data : JSON.stringify(exportResult.data);
                
                // 确定文件保存目录
                let saveDir: string;
                if (filePath) {
                  saveDir = path.dirname(filePath);
                } else {
                  const workspaceFolders = vscode.workspace.workspaceFolders;
                  saveDir = workspaceFolders ? path.join(workspaceFolders[0].uri.fsPath, scriptStoragePath || 'masscript') : '';
                }

                if (saveDir) {
                  // 确定文件扩展名
                  const scriptLanguage = (serverMetadata.data.SCRIPTLANGUAGE || 'javascript').toLowerCase();
                  const extMap: Record<string, string> = {
                    'javascript': 'js', 'js': 'js', 'python': 'py', 'jython': 'py',
                    'py': 'py', 'nashorn': 'js', 'ecmascript': 'js', 'mbr': 'py'
                  };
                  const ext = extMap[scriptLanguage] || 'js';
                  
                  // 保存为 脚本名-版本号.ext
                  const serverFileName = `${autoscript}-${serverVersion}.${ext}`;
                  const serverFilePath = path.join(saveDir, serverFileName);
                  fs.writeFileSync(serverFilePath, serverSourceCode, 'utf-8');
                  logger.info(`[pushScriptToMaximo] 已保存服务器脚本: ${serverFilePath}`);

                  // 左下角状态栏提示用户
                  ConfigPanel.showVersionWarning(
                    `服务器有更新: ${autoscript} (服务器:${serverVersion} 本地:${localVersion || '无'}) 点击查看`,
                    serverFilePath
                  );
                  vscode.window.showErrorMessage(
                    `⚠️ 服务器版本(${serverVersion})高于本地版本(${localVersion || '无'})，已生成服务器版本文件: ${serverFileName}，推送已取消`
                  );
                  logger.info(`[pushScriptToMaximo] 服务器版本高于本地版本，已生成服务器版本文件，阻止推送避免覆盖`);
                  // 服务器版本高于本地版本，阻止推送，直接返回
                  return { success: false, errorMessage: `服务器版本(${serverVersion})高于本地(${localVersion || '无'})，推送已取消，请查看左下角状态栏` };
                }
              } else {
                logger.warn(`[pushScriptToMaximo] 拉取服务器脚本源代码失败，状态码: ${exportResult.status}`);
                // 拉取失败不影响推送流程，继续执行
              }
            }
          }
        }
      } catch (versionCheckError: any) {
        // 版本检查失败只记录日志，不阻止推送流程
        logger.warn(`[pushScriptToMaximo] 版本检查失败: ${versionCheckError.message}，继续推送`);
      }

      var historyResult: { version: string; logLevel: any } = { version: '', logLevel: undefined };
      // 步骤1: 保存历史记录（失败只记录日志，继续执行）
      let version: string | undefined;
      try {
        logger.debug(`[pushScriptToMaximo] 正在保存历史记录: ${autoscript}, filePath: ${filePath || '未提供'}, storagePath: ${scriptStoragePath}`);
        historyResult = await ConfigPanel._saveScriptHistoryStatic(autoscript, source, serverUrl, authType, maxauth, apiKey, aliasName, scriptStoragePath, logger, filePath);
        version = historyResult.version;
        logger.info(`[pushScriptToMaximo] 获取版本号: ${version}`);
      } catch (historyError: any) {
        logger.error(`[pushScriptToMaximo] 保存历史记录失败: ${historyError.message}`);
      }
      
      // 步骤1: 检查脚本是否存在
      const checkUrl = `os/MXAPIAUTOSCRIPT?lean=1&oslc.select=autoscript&oslc.where=autoscript="${autoscript}"`;
      
      const checkResult = await httpRequestToMaximo({
        url: checkUrl,
        method: 'GET'
      });
      
      
      if (checkResult.status === 200 && checkResult.data) {
        const memberCount = checkResult.data.member ? checkResult.data.member.length : 0;
        if (memberCount === 0) {
        const errorMsg = '脚本不存在,需要先新建,或者导入';
        logger.error(errorMsg);
        ConfigPanel.sendMessageToWebview('pushScriptError', { error: errorMsg });
        return { success: false, errorMessage: errorMsg };
        }
      }else{
        console.log(checkResult);
        logger.info(`[PushScript] 检查脚本结果: ${JSON.stringify(checkResult.data)}`);
        const errorMsg = `检查脚本失败: ${checkResult.status}`;
        ConfigPanel.sendMessageToWebview('pushScriptError', { error: errorMsg });
        return { success: false, errorMessage: errorMsg };
      }
      
      // 步骤2: 决定使用创建还是更新
      let deployUrl:string;
      let deployMethod: 'POST'|'PATCH' = 'POST';
      
        // 更新现有脚本
      deployUrl = `os/MXSCRIPT/_${Buffer.from(autoscript).toString('base64')}`;
      deployMethod = 'POST';
      
      // 步骤3: 构建请求体 - 遍历 customFields，将所有字段添加为 spi: 前缀
      const deployBody: any = {};
      
      
      // 确保必要的字段存在
      if (!deployBody['spi:autoscript']) {
        deployBody['spi:autoscript'] = autoscript;
      }
      if (!deployBody['spi:source']) {
        deployBody['spi:source'] = source.replace(/\r\n/g, '\n');
      }
      // 如果 version 存在，添加 version 字段
      if (version) {
        deployBody['spi:version'] = version;
        logger.info(`[pushScriptToMaximo] 推送脚本时包含版本号: ${version}`);
      }
      if (historyResult&&historyResult.logLevel!=undefined&&historyResult.logLevel!=null&&historyResult.logLevel!='') {
        deployBody['spi:loglevel'] = historyResult.logLevel;
      }
      
      // 步骤4: 发送请求
      const deployResult = await httpRequestToMaximo({
        url: deployUrl,
        method: deployMethod,
        headers: {
          'x-method-override': 'PATCH'
        },
        data: deployBody

      });
      if(deployResult.data&&deployResult.data.status&&deployResult.data.status==='error'){
        const errorMsgText = `[pushScriptToMaximo] ❌ 部署失败: ${deployResult.data.status} ${JSON.stringify(deployResult.data.message)}`;
        logger.error(errorMsgText);
        // 前端 Webview 使用 HTML 格式，后端通知使用纯文本格式
        ConfigPanel.sendMessageToWebview('pushXmlError', { error: errorMsgText }, true);
        return { success: false, errorMessage: errorMsgText };
      }
      if(deployResult.status === 200 || deployResult.status === 201 || deployResult.status === 204){
        return { success: true }
      }else{
        console.error(deployResult);
        const errorMsg = `部署失败: ${deployResult.status} ${JSON.stringify(deployResult.data)}`;
        logger.error(`[pushScriptToMaximo] ❌ ${errorMsg}`);
        ConfigPanel.sendMessageToWebview('pushScriptError', { error: errorMsg });
        return { success: false, errorMessage: errorMsg }
      }
      
      
    } catch (error: any) {
      console.log(error);
      const errorMsg = `[_deployScript] 部署失败: ${error.message}`;
      logger.error(errorMsg);
      ConfigPanel.sendMessageToWebview('pushScriptError', { error: errorMsg });
      return { success: false, errorMessage: errorMsg };
    }
  }

  /**
   * 推送 XML 文件到 Maximo（静态方法，供 extension.ts 调用）
   * @returns { success: boolean, errorMessage?: string }
   */
  public static async pushXmlToMaximo(
    xmlContent: string,
    logger: vscode.LogOutputChannel
  ): Promise<{ success: boolean; errorMessage?: string }> {
    try {
      // 从配置中读取服务器信息
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const maxauth = config.get<string>('maxauth', '');
      const apiKey = config.get<string>('apiKey', '');
      const aliasName = config.get<string>('aliasName', '');
      const scriptStoragePath = config.get<string>('scriptStoragePath', 'masscript');
      const pushXmlAlwaysUseMaxauth = config.get<boolean>('pushXmlAlwaysUseMaxauth', true);  // 获取配置，默认为 true
      
      if (!serverUrl) {
        logger.error('[checkConfig] 服务器地址未配置');
        const errorMsg = '服务器地址未配置';
        ConfigPanel.sendMessageToWebview('pushXmlError', { error: errorMsg });
        return { success: false, errorMessage: errorMsg };
      }
      
      if (!maxauth && pushXmlAlwaysUseMaxauth) {
        logger.error('[checkConfig] MAXAUTH 未配置');
        const errorMsg = 'MAXAUTH 未配置,推送应用xml需要使用MAXAUTH';
        ConfigPanel.sendMessageToWebview('pushXmlError', { error: errorMsg });
        return { success: false, errorMessage: errorMsg };
      }
      

      logger.info('[pushXmlToMaximo] 开始推送 XML...');

      const hostname = require('os').hostname();
      const aliasNameConfig = config.get('aliasName', '');
      let deployUrl = `script/SKS.AUTOSCRIPT.SCREENS`;
      const queryParams: string[] = [];
      if (hostname) {
        queryParams.push(`_clenthost=${encodeURIComponent(hostname)}`);
      }
      if (aliasNameConfig) {
        queryParams.push(`_aliasname=${encodeURIComponent(aliasNameConfig)}`);
      }
      if (queryParams.length > 0) {
        deployUrl += '?' + queryParams.join('&');
      }
      
      // 根据配置决定是否强制使用 MAXAUTH
      const requestOptions: any = {
        url: deployUrl,
        method: 'POST',
        noAuth: true,
        headers: {
          'Content-Type': 'application/xml',
        },
        data: xmlContent,
        logger: logger
      };
      
      // 如果启用了“始终使用 MAXAUTH”，则强制指定认证类型
      if (pushXmlAlwaysUseMaxauth) {
        requestOptions.authTypeIn = 'maxauth';
        logger.info('[pushXmlToMaximo] 已启用“始终使用 MAXAUTH”配置');
      } else {
        requestOptions.noAuth = false
        logger.info('[pushXmlToMaximo] 未启用“始终使用 MAXAUTH”配置，将使用当前认证方式');
      }
      
      const deployResult = await httpRequestToMaximo(requestOptions);
      if(deployResult.data&&deployResult.data.status&&deployResult.data.status==='error'){
        const errorMsgHtml = [`[pushXmlToMaximo] ❌ 部署失败: ${deployResult.data.status} ${JSON.stringify(deployResult.data.message)}
`,`
💡 提示：
`,`
1. 推送应用 XML 需要使用 MAXAUTH 授权方式
`,`
2. 如果之前使用过 API Key，请点击"测试连接"清除 Cookie 缓存`];
        const errorMsgText = `[pushXmlToMaximo] ❌ 部署失败: ${deployResult.data.status} ${JSON.stringify(deployResult.data.message)}

💡 提示：
1. 推送应用 XML 需要使用 MAXAUTH 授权方式
2. 如果之前使用过 API Key，请点击"测试连接"清除 Cookie 缓存`;
        logger.error(errorMsgText);
        // 前端 Webview 使用 HTML 格式，后端通知使用纯文本格式
        ConfigPanel.sendMessageToWebview('pushXmlError', { error: errorMsgHtml }, true);
        return { success: false, errorMessage: errorMsgText };
      }
      const { hasError, errorMsg, successMsg } = checkResponseHasError(deployResult, logger, '[pushXmlToMaximo]');
      if(hasError){
        logger.error(errorMsg);
        ConfigPanel.sendMessageToWebview('pushXmlError', { error: errorMsg });
        return { success: false, errorMessage: errorMsg };
      }
      logger.info('[pushXmlToMaximo] ✅ XML 推送成功');
      ConfigPanel.sendMessageToWebview('pushXmlSuccess', { message: 'XML 推送成功' });
      return { success: true };

      // if (deployResult.status === 200 || deployResult.status === 201 || deployResult.status === 204) {
      //   logger.info('[pushXmlToMaximo] ✅ XML 推送成功');
      //   ConfigPanel.sendMessageToWebview('pushXmlSuccess', { message: 'XML 推送成功' });
      //   return { success: true };
      // } else {
      //   const errorMsg = `[pushXmlToMaximo] ❌ 部署失败: ${deployResult.status} ${JSON.stringify(deployResult.data)}`;
      //   logger.error(errorMsg);
      //   ConfigPanel.sendMessageToWebview('pushXmlError', { error: errorMsg });
      //   return { success: false, errorMessage: errorMsg };
      // }
    } catch (error: any) {
      logger.error(error)
      const errorMsg = `[pushXmlToMaximo] ❌ 推送失败: ${error.message}`;
      logger.error(errorMsg);
      ConfigPanel.sendMessageToWebview('pushXmlError', { error: errorMsg });
      return { success: false, errorMessage: errorMsg };
    }
  }

  /**
   * 修复应用 XML 推送：获取 SKS.AUTOSCRIPT.SCREENS 脚本内容并通过 MXAPIAUTOSCRIPT 接口推送（静态方法，供 extension.ts 调用）
   * @returns { success: boolean, errorMessage?: string }
   */
  public static async repairAppXmlPush(
    logger: vscode.LogOutputChannel
  ): Promise<{ success: boolean; errorMessage?: string }> {
    try {
      logger.info('[RepairAppXmlPush] 开始修复应用 XML 推送...');

      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');

      if (!serverUrl) {
        const errorMsg = '服务器地址未配置';
        logger.error(`[RepairAppXmlPush] ${errorMsg}`);
        return { success: false, errorMessage: errorMsg };
      }

      if (!ConfigPanel.checkConfig()) {
        const errorMsg = '配置不完整，请先在配置面板中设置服务器信息';
        logger.error(`[RepairAppXmlPush] ${errorMsg}`);
        return { success: false, errorMessage: errorMsg };
      }

      const scriptName = 'SKS.AUTOSCRIPT.SCREENS';

      // 步骤1: 通过 SKS_EXP_AUTOSCRIPTBYNAME 获取脚本源代码
      logger.info(`[RepairAppXmlPush] 正在获取脚本源代码: ${scriptName}`);
      const exportUrl = `script/SKS_EXP_AUTOSCRIPTBYNAME`;
      const exportResult = await httpRequestToMaximo({
        url: exportUrl,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        data: { 'AUTOSCRIPT': scriptName }
      });

      if (exportResult.status !== 200 || !exportResult.data) {
        const errorMsg = `获取脚本源代码失败: HTTP ${exportResult.status}`;
        logger.error(`[RepairAppXmlPush] ${errorMsg}`);
        return { success: false, errorMessage: errorMsg };
      }

      var sourceCode = typeof exportResult.data === 'string' ? exportResult.data : JSON.stringify(exportResult.data);
      logger.info(`[RepairAppXmlPush] ✅ 成功获取脚本源代码，长度: ${sourceCode.length} 字符`);
      // if(sourceCode.endsWith("//")){
      //   sourceCode=sourceCode.substring(0, sourceCode.length - 2)
      // }else{
      //   sourceCode += "//";
      // }
      // 步骤2: 构建请求体并通过 MXAPIAUTOSCRIPT 接口推送
      const scriptId = '_' + Buffer.from(scriptName).toString('base64');
      const hostname = require('os').hostname();
      const aliasNameConfig = config.get('aliasName', '');
      let pushUrl = `os/MXAPIAUTOSCRIPT/${scriptId}?lean=1`;
      const queryParams: string[] = [];
      if (hostname) {
        queryParams.push(`_clenthost=${encodeURIComponent(hostname)}`);
      }
      if (aliasNameConfig) {
        queryParams.push(`_aliasname=${encodeURIComponent(aliasNameConfig)}`);
      }
      if (queryParams.length > 0) {
        pushUrl += '&' + queryParams.join('&');
      }

      const pushData = {
        description: 'Sharptree Screens Script',
        autoscript: scriptName,
        ibm_packagepath: 'sharptree.autoscript',
        loglevel: 'ERROR',
        changedate: new Date().toISOString(),
        source: sourceCode
      };
      //AUTOSCRIPT
      logger.info(`[RepairAppXmlPush] 正在推送脚本: ${scriptName}`);
      const pushResult = await httpRequestToMaximo({
        url: pushUrl,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-method-override': 'PATCH'
        },
        data: pushData
      });

      if (pushResult.data && pushResult.data.status && pushResult.data.status === 'error') {
        const errorMsg = `推送失败: ${pushResult.data.status} ${JSON.stringify(pushResult.data.message || '')}`;
        logger.error(`[RepairAppXmlPush] ❌ ${errorMsg}`);
        return { success: false, errorMessage: errorMsg };
      }

      logger.info(`[RepairAppXmlPush] ✅ 修复推送成功: ${scriptName}`);
      return { success: true };

    } catch (error: any) {
      const errorMsg = `修复推送失败: ${error.message}`;
      logger.error(`[RepairAppXmlPush] ❌ ${errorMsg}`);
      return { success: false, errorMessage: errorMsg };
    }
  }

  /**
   * 比较两个语义化版本号 (如 "1.0.1" vs "1.0.2")
   * @returns 正数表示 v1 > v2，负数表示 v1 < v2，0 表示相等
   */
  private static _compareVersions(v1: string, v2: string): number {
    if (!v2) return 1;  // v2 为空，v1 视为更大
    if (!v1) return -1; // v1 为空，v2 视为更大
    
    const parts1 = v1.split('.').map(p => parseInt(p) || 0);
    const parts2 = v2.split('.').map(p => parseInt(p) || 0);
    const maxLen = Math.max(parts1.length, parts2.length);
    
    for (let i = 0; i < maxLen; i++) {
      const p1 = parts1[i] || 0;
      const p2 = parts2[i] || 0;
      if (p1 !== p2) return p1 - p2;
    }
    return 0;
  }

  /**
   * 保存脚本历史记录（静态版本，供 extension.ts 调用）
   */
  private static async _saveScriptHistoryStatic(
    autoscript: string,
    source: string,
    serverUrl: string,
    authType: string,
    maxauth: string,
    apiKey: string,
    aliasName: string,
    scriptStoragePath: string,
    logger: vscode.LogOutputChannel,
    filePath?: string  // 可选：脚本文件的完整路径
  ): Promise<{ version: string; logLevel: any }> {
    let version: string = '1.0.1'; // 默认版本
    
    try {
      let jsonFilePath: string;

      // 如果提供了文件路径，使用文件所在目录；否则使用配置的 storagePath
      if (filePath) {
        const fileDir = path.dirname(filePath);
        jsonFilePath = path.join(fileDir, `${autoscript}.json`);
        logger.debug(`[_saveScriptHistory] 使用脚本所在目录: ${fileDir}`);
      } else {
        // 获取工作区根目录
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders || workspaceFolders.length === 0) {
          logger.warn('[_saveScriptHistory] 未打开工作区，跳过版本管理');
          return { version: '', logLevel: undefined };
        }
        const workspaceRoot = workspaceFolders[0].uri.fsPath;
        jsonFilePath = path.join(workspaceRoot, scriptStoragePath || 'masscript', `${autoscript}.json`);
        logger.debug(`[_saveScriptHistory] 使用配置的存储路径: ${scriptStoragePath}`);
      }

      var loglevel = undefined;
      logger.debug(`[_saveScriptHistory] 正在检查 JSON 文件: ${jsonFilePath}`);
      var jsonData = null;
      // 检查 JSON 文件是否存在
      if (fs.existsSync(jsonFilePath)) {
        logger.debug(`[_saveScriptHistory] JSON 文件存在，正在读取: ${jsonFilePath}`);
        try {
          const fileContent = fs.readFileSync(jsonFilePath, 'utf-8');
          jsonData = JSON.parse(fileContent);
          if(jsonData&&jsonData.loglevel!==undefined&&jsonData.loglevel!==null&&jsonData.loglevel!==''){
            loglevel = jsonData.loglevel
          }
          
          if (jsonData.version) {
            version = jsonData.version;
            logger.debug(`[_saveScriptHistory] 当前版本: ${version}`);
            
            // 检查最后一个 '.' 后面的字符是否是数字
            const parts = version.split('.');
            const lastPart = parts[parts.length - 1];
            
            if (/^\d+$/.test(lastPart)) {
              // 是数字，递增
              const newNumber = parseInt(lastPart) + 1;
              parts[parts.length - 1] = newNumber.toString();
              version = parts.join('.');
              
              // 写回 JSON 文件
              jsonData.version = version;
              fs.writeFileSync(jsonFilePath, JSON.stringify(jsonData, null, 2), 'utf-8');
              logger.info(`[_saveScriptHistory] 版本号已更新: ${version}`);
            } else {
              logger.debug(`[_saveScriptHistory] 版本号最后一部分不是数字，保持原版本: ${version}`);
            }
          }
        } catch (parseError: any) {
          logger.error(`[_saveScriptHistory] 解析 JSON 文件失败: ${parseError.message}`);
        }
      } else {
        logger.debug(`[_saveScriptHistory] JSON 文件不存在，使用默认版本: ${version}`);
      }

      // 获取本机主机名
      const os = require('os');
      const hostname = os.hostname();

      // 构建历史记录请求
      const historyUrl = `${serverUrl}/api/script/SKS_AUTOSCRIPT_HISTORY_SAVE`;
      var historyBody = {
        source: source,
        autoscript: autoscript,
        version: version,
        aliasname: aliasName || '',
        hostname: hostname
      };
      
      // if(jsonData&&Reflect.has(jsonData, 'ibm_packagepath')){
      //   historyBody.ibm_packagepath = jsonData.ibm_packagepath;
      // }

      logger.debug(`[_saveScriptHistory] 正在保存历史记录: ${autoscript}, 版本: ${version}, 主机名: ${hostname}`);

      // 发送请求
      const result = await httpRequestToMaximo({
        url: historyUrl,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authType === 'maxauth' ? { 'MAXAUTH': maxauth } : { 'apiKey': apiKey })
        },
        data: historyBody
      });

      if (result.status === 200 || result.status === 201) {
        logger.info(`[_saveScriptHistory] ✅ 历史记录保存成功: ${autoscript} v${version}`);
      } else {
        logger.error(`[_saveScriptHistory] 历史记录保存失败，状态码: ${result.status}`);
      }
    } catch (error: any) {
      logger.error(`[_saveScriptHistory] 保存历史记录异常: ${error.message}`);
      throw error; // 重新抛出异常，让调用者处理
    }
    return {
      version: version,
      logLevel: loglevel
    };
  }

  /**
   * 通用的脚本部署方法（先查后改）
   * @param customFields 自定义字段对象，包含 autoscript、description、source 等
   * @returns 是否成功
   */
  private async _deployScript(
    customFields: any
  ): Promise<boolean> {
    try {
      var autoscript: string = customFields.autoscript;
      var description: string = customFields.description;
      var source: string = customFields.source;
      if (!autoscript || !source) {
        logger.error('[_deployScript] autoscript, source 缺少必要参数');
        return false;
      }
      if(!description){
        description=autoscript;
      }
      // 从配置中读取服务器信息
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const authType = config.get<string>('authType', 'maxauth');
      const maxauth = config.get<string>('maxauth', '');
      const apiKey = config.get<string>('apiKey', '');
      
      if (!serverUrl) {
        logger.error('[_deployScript] 服务器地址未配置');
        return false;
      }
      
      if (authType === 'maxauth' && !maxauth) {
        logger.error('[_deployScript] MAXAUTH 未配置');
        return false;
      }
      
      if (authType === 'apikey' && !apiKey) {
        logger.error('[_deployScript] API Key 未配置');
        return false;
      }
      
      // 步骤1: 检查脚本是否存在
      const checkUrl = `os/MXAPIAUTOSCRIPT?lean=1&oslc.select=autoscript&oslc.where=autoscript="${autoscript}"`;
      
      const checkResult = await httpRequestToMaximo({
        url: checkUrl,
        method: 'GET',
        headers: {
          ...(authType === 'maxauth' ? { 'MAXAUTH': maxauth } : { 'apiKey': apiKey })
        }
      });
      
      let scriptExists = false;
      let scriptHref = null;
      
      if (checkResult.status === 200 && checkResult.data) {
        const memberCount = checkResult.data.member ? checkResult.data.member.length : 0;
        if (memberCount === 1) {
          scriptExists = true;
          scriptHref = checkResult.data.member[0].href;
        }
      }
      
      // 步骤2: 决定使用创建还是更新
      let deployUrl: string;
      let deployMethod: 'POST' | 'PATCH' = 'POST';
      const deployHeaders: any = {
        'Content-Type': 'application/json',
        ...(authType === 'maxauth' ? { 'MAXAUTH': maxauth } : { 'apiKey': apiKey })
      };
      
      if (scriptExists && scriptHref) {
        // 更新现有脚本
        deployUrl = scriptHref;
        deployHeaders['Content-Type'] = 'application/merge-patch+json';
        deployHeaders['x-method-override'] = 'PATCH';
      } else {
        // 创建新脚本
        deployUrl = `os/MXAPIAUTOSCRIPT`;
      }
      
      // 步骤3: 构建请求体 - 遍历 customFields，将所有字段添加为 spi: 前缀
      const deployBody: any = {};
      
      // 遍历 customFields 对象的所有属性
      for (const key in customFields) {
        if (customFields.hasOwnProperty(key)) {
          // 跳过 autoscript、description、source 这三个特殊字段（它们会被单独处理）
          if (key.toLowerCase() === 'autoscript' || key.toLowerCase() === 'description' || key.toLowerCase() === 'source') {
            continue;
          }
          if(key.toLowerCase().startsWith('sks:')
            ||key.toLowerCase() === 'changedate'
            ||key.toLowerCase() === 'statusdate'
          ){
            // 跳过 sks: 开头的字段
            continue;
          }
          
          // 其他字段都添加 spi: 前缀
          const prefixedKey = `spi:${key.toLowerCase()}`;
          let value = (customFields as any)[key];
          var ignoreFieldsLaunchpoints = ['eventtype']
          if(key.toLowerCase() === 'launchpoints'){
            const launchPointsTmp = []
            for(const launchPoint of value){
              const launchPointTmp: any = {}
              for (const lpKey in launchPoint) {
                if(ignoreFieldsLaunchpoints.includes(lpKey.toLowerCase())){
                  continue;
                }
                if(lpKey.startsWith("sks:")){
                  continue;
                }
                if (launchPoint.hasOwnProperty(lpKey)) {
                  const prefixedKey = `spi:${lpKey.toLowerCase()}`;
                  launchPointTmp[prefixedKey] = (launchPoint as any)[lpKey];
                }
              }
              launchPointsTmp.push(launchPointTmp)
            }
            deployBody['spi:scriptlaunchpoint'] = launchPointsTmp;
            continue;
          }

          if(key.toLowerCase() === 'variables'){
            const variablesTmp = []
            for(const variable of value){
              const variableTmp: any = {}
              for (const lpKey in variable) {
                if (variable.hasOwnProperty(lpKey)) {
                  const prefixedKey = `spi:${lpKey.toLowerCase()}`;
                  variableTmp[prefixedKey] = (variable as any)[lpKey];
                }
              }
              variablesTmp.push(variableTmp)
            }
            deployBody['spi:autoscriptvars'] = variablesTmp;
            continue;
          }
          
          
          deployBody[prefixedKey] = value;
        }
      }
      
      // 确保必要的字段存在
      if (!deployBody['spi:autoscript']) {
        deployBody['spi:autoscript'] = autoscript;
      }
      if (!deployBody['spi:description']) {
        deployBody['spi:description'] = description;
      }
      if (!deployBody['spi:scriptlanguage']) {
        deployBody['spi:scriptlanguage'] = 'nashorn';
      }
      if (deployBody['spi:active'] === undefined) {
        deployBody['spi:active'] = true;
      }
      if (deployBody['spi:version'] === undefined || deployBody['spi:version'] === '') {
        deployBody['spi:version'] = '1.0.0';
      }
      if (source){
        deployBody['spi:source'] = source.replace(/\r\n/g, '\n');
      }else{
        deployBody['spi:source'] = ""
      }
      
      // 步骤4: 发送请求
      const deployResult = await httpRequestToMaximo({
        url: deployUrl,
        method: deployMethod,
        headers: deployHeaders,
        data: deployBody
      });
      const { hasError, errorMsg, successMsg } = checkResponseHasError(deployResult, logger, '[pushXmlToMaximo]');
      if (hasError) {
        logger.error(`[_deployScript] 部署失败: ${errorMsg}`);
        return false;
      }
      
      return true;
      
    } catch (error: any) {
      logger.error(`[_deployScript] 部署失败: ${error.message}`);
      return false;
    }
  }


  /**
   * 清空工具箱输出
   */
  private _clearToolboxOutput() {
    this._panel.webview.postMessage({
      command: 'clearToolboxOutput'
    });
  }

  public static async importScriptFromJson(
    scriptName: string,
    source: string,
    scriptConfig: any,
    logger: vscode.LogOutputChannel,
    filePath?: string
  ): Promise<{ success: boolean; errorMessage?: string }> {
    try {
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const authType = config.get<string>('authType', 'maxauth');
      const maxauth = config.get<string>('maxauth', '');
      const apiKey = config.get<string>('apiKey', '');
      const aliasName = config.get<string>('aliasName', '');
      const scriptStoragePath = config.get<string>('scriptStoragePath', 'masscript');

      if (!serverUrl || (authType === 'maxauth' && !maxauth) || (authType === 'apikey' && !apiKey)) {
        return { success: false, errorMessage: '配置不完整，请先在配置面板中设置服务器信息' };
      }

      let historyResult: { version: string; logLevel: any } = { version: '', logLevel: undefined };
      try {
        historyResult = await ConfigPanel._saveScriptHistoryStatic(scriptName, source, serverUrl, authType, maxauth, apiKey, aliasName, scriptStoragePath, logger, filePath);
      } catch (historyError: any) {
        logger.error(`[importScriptFromJson] 保存历史记录失败: ${historyError.message}`);
      }

      const ignoreFields = ['BINARYSCRIPTSOURCE', 'AUTOSCRIPTID', 'source'];
      const customFields: Record<string, any> = {};

      for (const [key, value] of Object.entries(scriptConfig)) {
        if (ignoreFields.includes(key.toUpperCase())) {
          continue;
        }
        customFields[key.toLowerCase()] = value;
      }

      customFields.autoscript = scriptName;
      customFields.source = source.replace(/\r\n/g, '\n');

      if (scriptConfig.scriptlanguage) {
        customFields.scriptlanguage = scriptConfig.scriptlanguage;
      }

      if (scriptConfig.active !== undefined) {
        customFields.active = scriptConfig.active === true || scriptConfig.active === 1 || scriptConfig.active === '1';
      } else {
        customFields.active = true;
      }

      const checkUrl = `os/MXAPIAUTOSCRIPT?lean=1&oslc.select=autoscript&oslc.where=autoscript="${scriptName}"`;
      const checkResult = await httpRequestToMaximo({
        url: checkUrl,
        method: 'GET',
        headers: {
          ...(authType === 'maxauth' ? { 'MAXAUTH': maxauth } : { 'apiKey': apiKey })
        }
      });

      let scriptExists = false;
      let scriptHref = null;

      if (checkResult.status === 200 && checkResult.data) {
        const memberCount = checkResult.data.member ? checkResult.data.member.length : 0;
        if (memberCount === 1) {
          scriptExists = true;
          scriptHref = checkResult.data.member[0].href;
        }
      }

      let deployUrl: string;
      let deployMethod: 'POST' | 'PATCH' = 'POST';
      const deployHeaders: any = {
        'Content-Type': 'application/json',
        ...(authType === 'maxauth' ? { 'MAXAUTH': maxauth } : { 'apiKey': apiKey })
      };

      if (scriptExists && scriptHref) {
        deployUrl = scriptHref;
        deployHeaders['Content-Type'] = 'application/merge-patch+json';
        deployHeaders['x-method-override'] = 'PATCH';
      } else {
        deployUrl = `os/MXAPIAUTOSCRIPT`;
      }

      const deployBody: any = {};

      for (const key in customFields) {
        if (customFields.hasOwnProperty(key)) {
          if (key.toLowerCase() === 'autoscript' || key.toLowerCase() === 'description' || key.toLowerCase() === 'source') {
            continue;
          }
          if (key.toLowerCase().startsWith('sks:') || key.toLowerCase() === 'changedate' || key.toLowerCase() === 'statusdate') {
            continue;
          }

          if (key.toLowerCase() === 'launchpoints') {
            const launchPointsTmp: any[] = [];
            for (const launchPoint of customFields[key]) {
              const launchPointTmp: any = {};
              for (const lpKey in launchPoint) {
                if (lpKey.toLowerCase() === 'eventtype' || lpKey.startsWith('sks:')) {
                  continue;
                }
                if (launchPoint.hasOwnProperty(lpKey)) {
                  launchPointTmp[`spi:${lpKey.toLowerCase()}`] = launchPoint[lpKey];
                }
              }
              launchPointsTmp.push(launchPointTmp);
            }
            deployBody['spi:scriptlaunchpoint'] = launchPointsTmp;
            continue;
          }

          if (key.toLowerCase() === 'variables') {
            const variablesTmp: any[] = [];
            for (const variable of customFields[key]) {
              const variableTmp: any = {};
              for (const vKey in variable) {
                if (variable.hasOwnProperty(vKey)) {
                  variableTmp[`spi:${vKey.toLowerCase()}`] = variable[vKey];
                }
              }
              variablesTmp.push(variableTmp);
            }
            deployBody['spi:autoscriptvars'] = variablesTmp;
            continue;
          }

          deployBody[`spi:${key.toLowerCase()}`] = customFields[key];
        }
      }

      if (!deployBody['spi:autoscript']) {
        deployBody['spi:autoscript'] = scriptName;
      }
      if (!deployBody['spi:description']) {
        deployBody['spi:description'] = scriptConfig.description || scriptName;
      }
      if (!deployBody['spi:scriptlanguage']) {
        deployBody['spi:scriptlanguage'] = scriptConfig.scriptlanguage || 'nashorn';
      }
      if (deployBody['spi:active'] === undefined) {
        deployBody['spi:active'] = true;
      }
      if (deployBody['spi:version'] === undefined || deployBody['spi:version'] === '') {
        deployBody['spi:version'] = '1.0.0';
      }
      if (source) {
        deployBody['spi:source'] = source.replace(/\r\n/g, '\n');
      } else {
        deployBody['spi:source'] = '';
      }

      const deployResult = await httpRequestToMaximo({
        url: deployUrl,
        method: deployMethod,
        headers: deployHeaders,
        data: deployBody
      });

      const { hasError, errorMsg } = checkResponseHasError(deployResult, logger, '[importScriptFromJson]');
      if (hasError) {
        return { success: false, errorMessage: errorMsg };
      }

      return { success: true };

    } catch (error: any) {
      logger.error(`[importScriptFromJson] 导入失败: ${error.message}`);
      return { success: false, errorMessage: error.message };
    }
  }

  /**
   * 部署单个脚本文件
   */
  private async _deploySingleFile(filePath: string) {
    try {
      this._sendToolboxOutput(`🔄 开始导入脚本: ${filePath}`);
      
      await this._deploySingleFileInternal(filePath);
      
      this._sendToolboxOutput(`✅ 脚本部署完成`);
    } catch (error: any) {
      this._sendToolboxOutput(`❌ 部署失败: ${error.message}`);
      logger.error(`[DeployScript] 部署失败: ${error.message}`);
    } finally {
      this._panel.webview.postMessage({ command: 'deployScriptComplete' });
    }
  }

  /**
   * 部署目录下的所有脚本
   */
  private async _deployDirectory(directoryPath: string, recursive: boolean) {
    try {
      this._sendToolboxOutput(`🔄 开始批量导入脚本 from: ${directoryPath}`);
      
      // 查找所有 JSON 文件
      const jsonFiles = this._findJsonFiles(directoryPath, recursive);
      
      if (jsonFiles.length === 0) {
        this._sendToolboxOutput('⚠️ 未找到任何 JSON 配置文件');
        this._panel.webview.postMessage({ command: 'deployScriptComplete' });
        return;
      }

      this._sendToolboxOutput(`📋 找到 ${jsonFiles.length} 个配置文件`);

      // 逐个部署
      let successCount = 0;
      let failCount = 0;

      for (let i = 0; i < jsonFiles.length; i++) {
        const filePath = jsonFiles[i];
        this._sendToolboxOutput(`\n[${i + 1}/${jsonFiles.length}] 处理: ${path.basename(filePath)}`);
        
        try {
          await this._deploySingleFileInternal(filePath);
          successCount++;
        } catch (error: any) {
          this._sendToolboxOutput(`❌ 失败: ${error.message}`);
          failCount++;
        }
      }

      this._sendToolboxOutput(`\n✅ 批量导入完成！成功: ${successCount}, 失败: ${failCount}`);
    } catch (error: any) {
      this._sendToolboxOutput(`❌ 批量导入失败: ${error.message}`);
      logger.error(`[DeployDirectory] 批量导入失败: ${error.message}`);
    } finally {
      this._panel.webview.postMessage({ command: 'deployScriptComplete' });
    }
  }

  /**
   * 查找目录下的所有 JSON 文件
   */
  private _findJsonFiles(dirPath: string, recursive: boolean): string[] {
    const jsonFiles: string[] = [];
    
    try {
      const entries = fs.readdirSync(dirPath, { withFileTypes: true });
      
      for (const entry of entries) {
        const fullPath = path.join(dirPath, entry.name);
        
        if (entry.isFile() && entry.name.endsWith('.json')) {
          jsonFiles.push(fullPath);
        } else if (recursive && entry.isDirectory()) {
          jsonFiles.push(...this._findJsonFiles(fullPath, recursive));
        }
      }
    } catch (error: any) {
      logger.error(`[FindJsonFiles] 读取目录失败: ${error.message}`);
    }
    
    return jsonFiles;
  }

  /**
   * 内部部署方法（不发送完成消息）
   */
  private async _deploySingleFileInternal(filePath: string): Promise<boolean> {
    try {
      this._sendToolboxOutput(`🔄 开始导入脚本: ${filePath}`);

      // 读取 JSON 配置文件
      if (!fs.existsSync(filePath)) {
        this._sendToolboxOutput(`❌ 配置文件不存在: ${filePath}`);
        return false;
      }

      const jsonContent = fs.readFileSync(filePath, 'utf-8');
      
      let config: any;
      try {
        config = JSON.parse(jsonContent);
      } catch (e: any) {
        this._sendToolboxOutput(`❌ JSON 解析失败: ${e.message}`);
        return false;
      }

      // 检查必需字段
      const requiredFields = ['autoscript', 'description', 'scriptlanguage'];
      const missingFields = requiredFields.filter((field: string) => !config[field]);
      if (missingFields.length > 0) {
        this._sendToolboxOutput(`❌ 配置文件缺少必需字段: ${missingFields.join(', ')}`);
        return false;
      }

      // 获取脚本名和语言
      const autoScript = config.autoscript;
      const scriptLanguage = config.scriptlanguage.toLowerCase();
      const isPython = (scriptLanguage === 'python' || scriptLanguage === 'jython');
      const scriptExt = isPython ? '.py' : '.js';

      // 构建脚本文件路径（与 JSON 文件同目录同名）
      const dirPath = path.dirname(filePath);
      const scriptFileName = autoScript + scriptExt;
      const scriptFilePath = path.join(dirPath, scriptFileName);

      this._sendToolboxOutput(`🔍 查找脚本文件: ${scriptFilePath}`);

      // 检查脚本文件是否存在
      if (!fs.existsSync(scriptFilePath)) {
        this._sendToolboxOutput(`❌ 未找到脚本文件: ${scriptFileName}`);
        return false;
      }

      const scriptContent = fs.readFileSync(scriptFilePath, 'utf-8');

      this._sendToolboxOutput(`📤 正在导入: ${autoScript}`);

      // 定义需要忽略的字段
      const ignoreFields = ['BINARYSCRIPTSOURCE', 'AUTOSCRIPTID'];

      // 构建自定义字段（从 JSON 配置中读取所有属性）
      const customFields: Record<string, any> = {};

      // 遍历 JSON 配置中的所有属性
      for (const [key, value] of Object.entries(config)) {
        // 如果字段在忽略列表中，则跳过
        if (ignoreFields.includes(key)) {
          continue;
        }

        if (key === 'SOURCE') {
          // SOURCE 字段使用脚本文件内容，不在这里设置
          continue;
        } else {
          // 将字段名转换为小写，以匹配 Maximo API 的要求
          customFields[key.toLowerCase()] = value;
        }
      }

      // 添加必要字段
      customFields.autoscript = autoScript;
      customFields.description = config.description;
      customFields.source = scriptContent.replace(/\r\n/g, '\n');
      customFields.scriptlanguage = config.scriptlanguage;
      
      // 处理 ACTIVE 字段
      if (config.active !== undefined) {
        customFields.active = config.active === true || config.active === 1 || config.active === '1';
      } else {
        customFields.active = true; // 默认为 true
      }
      if(!customFields.source){
        this._sendToolboxOutput(`❌ 源代码为空: ${autoScript}`);
      }

      // 调用通用部署方法
      const deployResult = await this._deployScript(customFields);

      if (deployResult) {
        this._sendToolboxOutput(`✅ 导入成功: ${autoScript}`);
        return true
      } else {
        this._sendToolboxOutput(`❌ 导入失败: ${autoScript}`);
        return false
      }

    } catch (error: any) {
      logger.error(`[_deploySingleFileInternal] 部署失败: ${error.message}`);
      this._sendToolboxOutput(`❌ 部署出错: ${error.message}`);
      return false
    }
  }


  /**
   * 初始化工具脚本（简化版2）
   */
  /**
   * 初始化 Maximo 开发工具脚本
   */
  private async _initScripts() {
    try {
      this._sendToolboxOutput('🚀 开始初始化 Maximo 开发工具脚本...');
      
      // 获取配置
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const authType = config.get<string>('authType', 'maxauth');
      const maxauth = config.get<string>('maxauth', '');
      const apiKey = config.get<string>('apiKey', '');
      
      if (!serverUrl) {
        this._sendToolboxOutput('❌ 请先在设置中配置服务器地址');
        return;
      }
      
      if (authType === 'maxauth' && !maxauth) {
        this._sendToolboxOutput('❌ 请先在设置中配置 MAXAUTH');
        return;
      }
      
      if (authType === 'apikey' && !apiKey) {
        this._sendToolboxOutput('❌ 请先在设置中配置 API Key');
        return;
      }
      
      // 获取扩展安装路径
      const scriptsDir = path.join(this._extensionUri.fsPath, 'public', 'maximo-developer-resources');
      
      this._sendToolboxOutput(`📂 脚本目录: ${scriptsDir}`);
      
      // 检查目录是否存在
      if (!fs.existsSync(scriptsDir)) {
        this._sendToolboxOutput(`❌ 脚本目录不存在: ${scriptsDir}`);
        return;
      }
      
      // 步骤1: 部署并执行 bootstrap 脚本（install）
      this._sendToolboxOutput('\n📦 步骤 1/2: 部署并执行 bootstrap 脚本...');
      
      const installFilePath = path.join(scriptsDir, 'SKS.AUTOSCRIPT.INSTALL.json');
      if (!fs.existsSync(installFilePath)) {
        this._sendToolboxOutput(`❌ install 脚本不存在: ${installFilePath}`);
        return;
      }
      const installScriptContent = fs.readFileSync(installFilePath, 'utf-8');
      // 使用通用方法部署脚本
     const deploySuccess=await this._deploySingleFileInternal(installFilePath) 
      
      if (!deploySuccess) {
        this._sendToolboxOutput('❌ Bootstrap 脚本部署失败');
        return;
      }
      
      this._sendToolboxOutput('✅ Bootstrap 脚本部署成功');
      
      // 执行 bootstrap 脚本
      this._sendToolboxOutput('⚙️ 正在执行 bootstrap 脚本...');
      const execUrl = `${serverUrl}/api/script/SKS.AUTOSCRIPT.INSTALL`;
      
      const execResult = await httpRequestToMaximo({
        url: execUrl,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(authType === 'maxauth' ? { 'MAXAUTH': maxauth } : { 'apiKey': apiKey })
        }
      });
      
      if (execResult.status !== 200) {
        this._sendToolboxOutput(`❌ Bootstrap 执行失败: HTTP ${execResult.status}`);
        this._sendToolboxOutput(`错误信息: ${JSON.stringify(execResult.data)}`);
        return;
      }
      
      this._sendToolboxOutput('✅ Bootstrap 脚本执行成功');
      
      // 步骤2: 部署其余脚本
      this._sendToolboxOutput('\n📦 步骤 2/2: 部署其他工具脚本...');
      
      interface ScriptInfo {
        _fileName: string;
        autoscript: string;
        description: string;
        version: string;
        scriptlanguage: string;
        _sourceDir: string;  // 记录脚本来源目录
      }
      
      const okJsonFiles = [];

      
      // 定义要扫描的目录列表
      const scanDirs = [
        { path: scriptsDir, name: '主目录' },
        { path: path.join(scriptsDir, '..', 'sks_tooljs'), name: 'sks_tooljs' }
      ];
      
      
      for (const dir of scanDirs) {
        this._sendToolboxOutput(`📂 脚本目录: ${dir.path}`);
        try {
          // 检查目录是否存在
          if (!fs.existsSync(dir.path)) {
            this._sendToolboxOutput(`  ⚠️ 目录不存在，跳过: ${dir.name} (${dir.path})`);
            continue;
          }
          
          // 读取目录下的所有 JSON 文件
          const jsonFiles = fs.readdirSync(dir.path).filter(f => f.endsWith('.json'));
          this._sendToolboxOutput(`  📋 ${dir.name}: 找到 ${jsonFiles.length} 个脚本配置文件`);
          
          for (const jsonFile of jsonFiles) {
            try {
              const jsonPath = path.join(dir.path, jsonFile);
              const jsonContent = fs.readFileSync(jsonPath, 'utf-8');
              const jsonData = JSON.parse(jsonContent);
              
              // 从 JSON 文件中获取 autoscript 和 description
              if (jsonData.autoscript && jsonData.description) {
                // 对应的 .js 文件名
                const jsFileName = jsonFile.replace('.json', '.js');
                
                okJsonFiles.push({
                  jsFileName: jsFileName,
                  _sourceDir: dir.path,
                  jsonFileName: jsonFile,
                  autoscript:jsonData
                });
              }
            } catch (error: any) {
              this._sendToolboxOutput(`  ⚠️ 解析 ${jsonFile} 失败: ${error.message}`);
            }
          }
        } catch (error: any) {
          this._sendToolboxOutput(`  ⚠️ 扫描 ${dir.name} 目录失败: ${error.message}`);
        }
      }
      
      if (okJsonFiles.length === 0) {
        this._sendToolboxOutput('  ⚠️ 未找到有效的脚本配置');
        return;
      }
      
      this._sendToolboxOutput(`  ✅ 共准备部署 ${okJsonFiles.length} 个脚本\n`);
      
      let successCount = 0;
      let failCount = 0;
      const totalFiles = okJsonFiles.length;
      
      for (let i = 0; i < okJsonFiles.length; i++) {
          const jsonConfig = okJsonFiles[i];
          var jsFileName = jsonConfig._sourceDir + path.sep + jsonConfig.jsonFileName;
        // 使用脚本来源目录构建完整路径
        
        try {
          this._sendToolboxOutput(`  [${i + 1}/${totalFiles}] 正在部署: ${jsFileName}`);
          
          if (!fs.existsSync(jsFileName)) {
            this._sendToolboxOutput(`  ⚠️ 文件不存在，跳过: ${jsFileName}`);
            failCount++;
            continue;
          }
          
          // 使用通用方法部署脚本
          const deployResult = await this._deploySingleFileInternal(jsFileName) 
          
          if (deployResult) {
            successCount++;
            this._sendToolboxOutput(`  ✅ 部署成功: ${jsFileName}`);
          } else {
            failCount++;
            this._sendToolboxOutput(`  ❌ 部署失败: ${jsFileName}`);
          }
        } catch (error: any) {
          failCount++;
          this._sendToolboxOutput(`  ❌ 处理 ${jsFileName} 时出错: ${error.message}`);
        }
      }
      
      this._sendToolboxOutput(`\n🎉 初始化工具脚本完成！成功: ${successCount}, 失败: ${failCount}`);
      
    } catch (error: any) {
      this._sendToolboxOutput(`❌ 初始化过程出错: ${error.message}`);
      logger.error(`[InitScripts] 初始化失败: ${error.message}`);
    } finally {
      this._panel.webview.postMessage({ command: 'initScriptsComplete' });
    }
  }

  /**
   * 初始化当前项目配置：复制 public/config 到工作区根目录，跳过已存在的文件
   */
  private async _initProject() {
    try {
      const workspaceFolders = vscode.workspace.workspaceFolders;
      if (!workspaceFolders || workspaceFolders.length === 0) {
        vscode.window.showErrorMessage('未检测到工作区，请先打开一个文件夹');
        return;
      }

      const sourceDir = path.join(this._extensionUri.fsPath, 'public', 'config');
      if (!fs.existsSync(sourceDir)) {
        vscode.window.showErrorMessage(`配置模板目录不存在: ${sourceDir}`);
        return;
      }

      const destDir = workspaceFolders[0].uri.fsPath;
      logger.info(`[InitProject] 从 ${sourceDir} 复制到 ${destDir}`);

      const result = await this._copyConfigFiles(sourceDir, destDir);

      if (result.copied === 0 && result.skipped === 0) {
        vscode.window.showWarningMessage('未找到任何配置文件');
        return;
      }

      if (result.copied > 0) {
        vscode.window.showInformationMessage(
          `✅ 项目配置初始化完成！新建 ${result.copied} 个文件，跳过 ${result.skipped} 个已存在文件`
        );
      } else {
        vscode.window.showInformationMessage(
          `ℹ️ 所有配置文件已存在（${result.skipped} 个），无需操作`
        );
      }

      logger.info(`[InitProject] 完成: 新建 ${result.copied}, 跳过 ${result.skipped}`);
    } catch (error: any) {
      logger.error(`[InitProject] 初始化失败: ${error.message}`);
      vscode.window.showErrorMessage(`初始化项目配置失败: ${error.message}`);
    }
  }

  /**
   * 递归复制配置文件，跳过已存在的文件
   */
  private async _copyConfigFiles(src: string, dest: string): Promise<{ copied: number; skipped: number }> {
    let copied = 0;
    let skipped = 0;

    const entries = await fs.promises.readdir(src, { withFileTypes: true });

    for (const entry of entries) {
      const srcPath = path.join(src, entry.name);
      const destPath = path.join(dest, entry.name);

      if (entry.isDirectory()) {
        await fs.promises.mkdir(destPath, { recursive: true });
        const sub = await this._copyConfigFiles(srcPath, destPath);
        copied += sub.copied;
        skipped += sub.skipped;
      } else {
        if (fs.existsSync(destPath)) {
          logger.info(`[InitProject] 跳过已存在文件: ${destPath}`);
          const selection = await vscode.window.showInformationMessage(`跳过已存在的文件: ${path.basename(destPath)}`, '查看源文件');
          if (selection === '查看源文件') {
            const uri = vscode.Uri.file(srcPath);
            const doc = await vscode.workspace.openTextDocument(uri);
            await vscode.window.showTextDocument(doc);
          }
          skipped++;
        } else {
          await fs.promises.copyFile(srcPath, destPath);
          logger.info(`[InitProject] 已复制: ${destPath}`);
          copied++;
        }
      }
    }

    return { copied, skipped };
  }

  /**
   * 打开配置模板目录
   */
  private async _openConfigDir() {
    try {
      const configDir = path.join(this._extensionUri.fsPath, 'public', 'config');
      if (!fs.existsSync(configDir)) {
        vscode.window.showErrorMessage(`配置模板目录不存在: ${configDir}`);
        return;
      }
      const uri = vscode.Uri.file(configDir);
      await vscode.env.openExternal(uri);
      logger.info(`[OpenConfigDir] 已打开配置目录: ${configDir}`);
    } catch (error: any) {
      logger.error(`[OpenConfigDir] 打开配置目录失败: ${error.message}`);
      vscode.window.showErrorMessage(`打开配置目录失败: ${error.message}`);
    }
  }

  /**
   * 选择导出目录
   */
  private async _selectDirectoryForExtract() {
    const result = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: '选择导出目录'
    });

    if (result && result.length > 0) {
      const exportPath = result[0].fsPath;
      
      // 保存到 VSCode 配置（持久化）
      const config = vscode.workspace.getConfiguration('maximoScript');
      await config.update('exportDirectory', exportPath, vscode.ConfigurationTarget.Global);
      
      logger.info(`[ExportDirectory] 导出目录已保存: ${exportPath}`);
      
      this._panel.webview.postMessage({
        command: 'setExtractDirectoryPath',
        path: exportPath
      });
      
      this._panel.webview.postMessage({
        command: 'showMessage',
        type: 'success',
        text: '导出目录已保存'
      });
    }
  }

  /**
   * 选择导出应用XML目录
   */
  private async _selectDirectoryForExtractXml() {
    const result = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: '选择导出目录'
    });

    if (result && result.length > 0) {
      const exportPath = result[0].fsPath;
      
      // 保存到 VSCode 配置（持久化）
      const config = vscode.workspace.getConfiguration('maximoScript');
      await config.update('exportXmlDirectory', exportPath, vscode.ConfigurationTarget.Global);
      
      logger.info(`[ExportXmlDirectory] 导出应用XML目录已保存: ${exportPath}`);
      
      this._panel.webview.postMessage({
        command: 'setExtractXmlDirectoryPath',
        path: exportPath
      });
      
      this._panel.webview.postMessage({
        command: 'showMessage',
        type: 'success',
        text: '导出目录已保存'
      });
    }
  }

  /**
   * 导出应用的 MAFAPPDATA zip 包（应用没有 MAF 应用包时静默跳过）
   * @returns ok=true 表示已保存；message 仅在有异常时返回
   */
  private async _exportAppMafZip(appName: string, saveDir: string, langcode?: string): Promise<{ ok: boolean; fileName?: string; message?: string }> {
    try {
      const params = ['_action=exportAppZip', `app=${encodeURIComponent(appName)}`, '_format=base64'];
      if (langcode) {
        params.push(`_langcode=${langcode}`);
      }
      const zipResult = await httpRequestToMaximo({
        url: `script/SKS.AUTOSCRIPT.SCREENS?${params.join('&')}`,
        method: 'GET'
      });

      if (zipResult.status !== 200 || !zipResult.data || !zipResult.data.zipBase64) {
        return { ok: false, message: `HTTP ${zipResult.status}` };
      }

      const fileName = path.basename(String(zipResult.data.fileName || `${appName}.zip`)) || `${appName}.zip`;
      const zipFilePath = path.join(saveDir, fileName);
      fs.writeFileSync(zipFilePath, Buffer.from(zipResult.data.zipBase64, 'base64'));
      return { ok: true, fileName };
    } catch (error: any) {
      const msg = String(error?.message || error);
      // 应用没有 MAFAPPDATA 数据（zip_not_found）时静默跳过
      if (msg.includes('zip_not_found') || msg.includes('MAFAPPDATA')) {
        return { ok: false };
      }
      logger.warn(`[ExtractAppXml] 导出 ${appName} 的 MAFAPPDATA zip 失败: ${msg}`);
      return { ok: false, message: msg };
    }
  }

  /**
   * 导出 Maximo 应用 XML
   */
  private async _extractAppXml(directoryPath: string, autoCreateExportDir: boolean = true) {
    try {
      this._sendToolboxOutput('📦 开始导出所有应用 XML...');

      // 获取配置
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      
      if (!serverUrl) {
        this._sendToolboxOutput('❌ 请先在设置中配置服务器地址');
        return;
      }

      if (!ConfigPanel.checkConfig()) {
        this._sendToolboxOutput('❌ 配置不完整，请先在配置面板中设置服务器信息');
        return;
      }

      // 创建导出目录
      let exportDir: string;
      if (autoCreateExportDir) {
        const now = new Date();
        const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
        const backupDirName = `app_xml_backup_${dateStr}`;
        exportDir = path.join(directoryPath, backupDirName);
        this._sendToolboxOutput(`📁 导出目录: ${exportDir}（自动生成）`);
      } else {
        exportDir = directoryPath;
        this._sendToolboxOutput(`📁 导出目录: ${exportDir}`);
      }

      if (!fs.existsSync(exportDir)) {
        fs.mkdirSync(exportDir, { recursive: true });
      }

      // 步骤1: 获取所有应用名称
      this._sendToolboxOutput('\n📋 正在获取应用列表...');
      const extractXmlIgnoreMetadata = config.get('extractXmlIgnoreMetadata', false);
      const extractXmlExportMafZip = config.get('extractXmlExportMafZip', false);
      let screensUrl = `script/SKS.AUTOSCRIPT.SCREENS`;
      if (extractXmlIgnoreMetadata) {
        screensUrl += '?ignoreMetadata=true';
      }
      
      const screensResult = await httpRequestToMaximo({
        url: screensUrl,
        method: 'GET'
      });

      if (screensResult.status !== 200 || !screensResult.data) {
        this._sendToolboxOutput(`❌ 获取应用列表失败: HTTP ${screensResult.status}`);
        return;
      }

      let screenNames: string[];
      if (Array.isArray(screensResult.data.screenNames)) {
        screenNames = screensResult.data.screenNames;
      } else {
        this._sendToolboxOutput('❌ 应用列表格式不正确');
        return;
      }

      this._sendToolboxOutput(`✅ 共找到 ${screenNames.length} 个应用`);

      let successCount = 0;
      let failCount = 0;
      let mafZipCount = 0;
      let mafZipFailCount = 0;
      const totalCount = screenNames.length;
      const config2 = vscode.workspace.getConfiguration('maximoScript');
      const MAX_CONCURRENT = config2.get('extractXmlThreadCount', 5);

      this._sendToolboxOutput(`🚀 开始导出，并发数: ${MAX_CONCURRENT}`);

      // 单个应用导出处理
      const exportSingleApp = async (screenName: string, index: number): Promise<boolean> => {
        try {
          this._sendToolboxOutput(`[${index + 1}/${totalCount}] 正在导出: ${screenName}`);

          // 步骤1: 导出应用信息 JSON
          const appInfoUrl = `script/SKS.AUTOSCRIPT.SCREENS?_action=exportAppInfo&app=${encodeURIComponent(screenName)}&_include=presentation`;
          const appInfoResult = await httpRequestToMaximo({
            url: appInfoUrl,
            method: 'GET'
          });

          if (appInfoResult.status !== 200 || !appInfoResult.data) {
            this._sendToolboxOutput(`  ❌ 获取失败: ${screenName} - HTTP ${appInfoResult.status}`);
            return false;
          }

          let appInfo: any = appInfoResult.data;
          if (typeof appInfo === 'string') {
            appInfo = JSON.parse(appInfo.replace(/^\uFEFF/, '').trim());
          }
          if (appInfo && appInfo.code !== undefined && appInfo.data) {
            appInfo = appInfo.data;
          }
          if (!appInfo || appInfo.status === 'error') {
            this._sendToolboxOutput(`  ❌ 导出失败: ${screenName} - 接口返回异常`);
            return false;
          }

          const appName = String(appInfo.app || screenName).toUpperCase();

          // 保存应用信息 JSON
          const jsonFilePath = path.join(exportDir, `${appName}.json`);
          fs.writeFileSync(jsonFilePath, JSON.stringify(appInfo, null, 2), 'utf-8');

          // 步骤2: 根据 JSON 判断是否包含应用 XML
          const presentationXml = appInfo.presentation && appInfo.presentation.PRESENTATION;
          if (typeof presentationXml === 'string' && presentationXml.trim() !== '') {
            fs.writeFileSync(path.join(exportDir, `${appName}.xml`), presentationXml, 'utf-8');
            this._sendToolboxOutput(`  ✅ 已保存: ${appName}.json / ${appName}.xml`);
          } else {
            this._sendToolboxOutput(`  ✅ 已保存: ${appName}.json（无应用 XML，跳过 xml）`);
          }

          // 步骤3: MAFAPPDATA 类型且启用开关时导出 zip
          if (appInfo.mafappdata) {
            if (extractXmlExportMafZip) {
              const zipResult = await this._exportAppMafZip(appName, exportDir);
              if (zipResult.ok) {
                mafZipCount++;
                this._sendToolboxOutput(`  🗜️ 已保存: ${zipResult.fileName}`);
              } else if (zipResult.message) {
                mafZipFailCount++;
                this._sendToolboxOutput(`  ⚠️ zip 导出失败: ${appName} - ${zipResult.message}`);
              }
            }
          } else if (extractXmlExportMafZip) {
            this._sendToolboxOutput(`  ℹ️ ${appName} 不是 MAFAPPDATA 类型，跳过 zip`);
          }
          return true;

        } catch (error: any) {
          this._sendToolboxOutput(`  ❌ 导出失败: ${screenName} - ${error.message}`);
          logger.error(`[ExtractAppXml] 导出 ${screenName} 失败: ${error.message}`);
          return false;
        }
      };

      // 分批并发执行导出（每批 MAX_CONCURRENT 个）
      for (let i = 0; i < totalCount; i += MAX_CONCURRENT) {
        const batch = screenNames.slice(i, i + MAX_CONCURRENT);
        const batchResults = await Promise.all(
          batch.map((screenName, idx) => exportSingleApp(screenName, i + idx))
        );
        for (const success of batchResults) {
          if (success) successCount++; else failCount++;
        }
      }

      this._sendToolboxOutput(`\n🎉 导出完成！成功: ${successCount}, 失败: ${failCount}`);
      if (extractXmlExportMafZip) {
        this._sendToolboxOutput(`🗜️ MAFAPPDATA zip: 已导出 ${mafZipCount} 个${mafZipFailCount > 0 ? `，失败 ${mafZipFailCount} 个` : ''}（没有 MAF 应用包的应用已跳过）`);
      }
      this._sendToolboxOutput(`📁 保存位置: ${exportDir}`);

      // 自动打包ZIP（仅当自动生成目录时有效）
      const zipCfg = vscode.workspace.getConfiguration('maximoScript');
      if (zipCfg.get('extractXmlZipEnabled', false) && autoCreateExportDir) {
        await this._zipExportDirectory(exportDir);
      }

    } catch (error: any) {
      this._sendToolboxOutput(`❌ 导出过程出错: ${error.message}`);
      logger.error(`[ExtractAppXml] 导出失败: ${error.message}`);
    } finally {
      this._panel.webview.postMessage({ command: 'extractAppXmlComplete' });
    }
  }

  /**
   * 导出 Maximo 脚本
   */
  private async _extractScripts(directoryPath: string, autoCreateExportDir: boolean = true) {
    try {
      this._sendToolboxOutput('📦 开始导出所有脚本...');

      // 获取配置
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const authType = config.get<string>('authType', 'maxauth');
      const maxauth = config.get<string>('maxauth', '');
      const apiKey = config.get<string>('apiKey', '');
      
      if (!serverUrl) {
        this._sendToolboxOutput('❌ 请先在设置中配置服务器地址');
        return;
      }
      
      if (authType === 'maxauth' && !maxauth) {
        this._sendToolboxOutput('❌ 请先在设置中配置 MAXAUTH');
        return;
      }
      
      if (authType === 'apikey' && !apiKey) {
        this._sendToolboxOutput('❌ 请先在设置中配置 API Key');
        return;
      }

      // 创建导出目录
      let exportDir: string;
      if (autoCreateExportDir) {
        // 自动生成带时间戳的子目录
        const now = new Date();
        const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
        const backupDirName = `autoscript_backup_${dateStr}`;
        exportDir = path.join(directoryPath, backupDirName);
        this._sendToolboxOutput(`📁 导出目录: ${exportDir}（自动生成）`);
      } else {
        // 直接使用选择的目录
        exportDir = directoryPath;
        this._sendToolboxOutput(`📁 导出目录: ${exportDir}（按包名结构组织）`);
      }

      // 检查目录是否存在，不存在则创建
      if (!fs.existsSync(exportDir)) {
        fs.mkdirSync(exportDir, { recursive: true });
      }

      // 获取所有脚本名称
      const scriptsUrl = `script/SKS_GET_AUTOSCRIPTNAMES`;
      
      const scriptsResult = await httpRequestToMaximo({
        url: scriptsUrl,
        method: 'GET'
      });

      if (scriptsResult.status !== 200 || !scriptsResult.data) {
        this._sendToolboxOutput(`❌ 获取脚本列表失败: HTTP ${scriptsResult.status}`);
        return;
      }

      // 解析脚本名称列表
      let scriptNames: any[];
      if (Array.isArray(scriptsResult.data)) {
        scriptNames = scriptsResult.data;
      } else if (scriptsResult.data.member && Array.isArray(scriptsResult.data.member)) {
        scriptNames = scriptsResult.data.member;
      } else {
        this._sendToolboxOutput('❌ 获取脚本列表失败，数据格式不正确');
        return;
      }

      this._sendToolboxOutput(`📋 共找到 ${scriptNames.length} 个脚本`);

      let successCount = 0;
      let failCount = 0;
      const totalCount = scriptNames.length;
      const config2 = vscode.workspace.getConfiguration('maximoScript');
      const MAX_CONCURRENT = config2.get('extractThreadCount', 5);

      this._sendToolboxOutput(`🚀 开始导出，并发数: ${MAX_CONCURRENT}`);

      // 单个脚本导出处理
      const exportSingleScript = async (scriptInfo: any, index: number): Promise<boolean> => {
        const scriptName = scriptInfo.autoScript || scriptInfo['oslc:autoscript'] || scriptInfo.autoscript;

        if (!scriptName) {
          this._sendToolboxOutput(`⚠️ 跳过无效脚本 [${index + 1}]`);
          return false;
        }

        try {
          this._sendToolboxOutput(`[${index + 1}/${totalCount}] 正在导出: ${scriptName}`);

          // 步骤1: 调用 SKS_GET_AUTOSCRIPTINFOBYNAME 获取元数据
          const metadataUrl = `script/SKS_GET_AUTOSCRIPTINFOBYNAME`;
          const metadataResult = await httpRequestToMaximo({
            url: metadataUrl,
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            data: { 'AUTOSCRIPT': scriptName }
          });

          if (metadataResult.status !== 200 || !metadataResult.data) {
            this._sendToolboxOutput(`❌ 获取元数据失败: ${scriptName} - 状态码: ${metadataResult.status}`);
            return false;
          }

          // 解析返回的JSON数据
          let metadata: any;
          try {
            metadata = typeof metadataResult.data === 'string' ? JSON.parse(metadataResult.data) : metadataResult.data;
          } catch (parseErr: any) {
            this._sendToolboxOutput(`❌ 解析元数据失败: ${scriptName} - ${parseErr.message}`);
            return false;
          }

          if (metadata.code !== 200 || !metadata.data) {
            this._sendToolboxOutput(`❌ 元数据响应错误: ${scriptName} - ${metadata.message}`);
            return false;
          }

          const scriptData = metadata.data;

          // 步骤2: 调用 SKS_EXP_AUTOSCRIPTBYNAME 获取源代码
          const exportUrl = `script/SKS_EXP_AUTOSCRIPTBYNAME`;
          const exportResult = await httpRequestToMaximo({
            url: exportUrl,
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            data: { 'AUTOSCRIPT': scriptName }
          });

          if (exportResult.status === 200 ) {
            var sourceCode = ""
            if( exportResult.data){
              // 获取源代码
              sourceCode = typeof exportResult.data === 'string' ? exportResult.data : JSON.stringify(exportResult.data);
            }

            // 确定文件扩展名
            const scriptLanguage = (scriptData.SCRIPTLANGUAGE || 'javascript').toLowerCase();
            const extMap: Record<string, string> = {
              'javascript': 'js',
              'js': 'js',
              'python': 'py',
              'jython': 'py',
              'py': 'py',
              'json': 'json',
              'nashorn': 'js',
              'ecmascript': 'js',
              'Nashorn': 'js',
              'MBR': 'py',
              'JavaScript': 'js',
              'JS': 'js',
              'ECMAScript': 'js'
            };
            const ext = extMap[scriptLanguage] || 'js';

            // 根据是否自动生成目录决定保存路径
            let scriptExportDir: string;
            
            // 按包名创建目录结构（如：com/example/script）- 永久生效
            // 使用 ibm_packagepath 字段（与 pull 脚本保持一致）
            const packagePathValue = scriptData.ibm_packagepath || scriptData.PACKAGEPATH;
            if (packagePathValue && packagePathValue.trim() !== '') {
              const packagePath = packagePathValue.replace(/\./g, path.sep);
              
              if (autoCreateExportDir) {
                // 未勾选：创建时间戳子目录 + 按包名组织
                scriptExportDir = path.join(exportDir, packagePath);
              } else {
                // 勾选：直接保存到选择的目录 + 按包名组织
                scriptExportDir = path.join(directoryPath, packagePath);
              }
              
              // 创建包目录
              if (!fs.existsSync(scriptExportDir)) {
                fs.mkdirSync(scriptExportDir, { recursive: true });
              }
            } else {
              // 没有包名，直接保存到导出目录
              scriptExportDir = exportDir;
            }

            // 保存配置文件（JSON格式）
            const configFileName = `${scriptName}.json`;
            const configFilePath = path.join(scriptExportDir, configFileName);
            fs.writeFileSync(configFilePath, JSON.stringify(scriptData, null, 2), 'utf-8');

            // 保存源代码文件
            const codeFileName = `${scriptName}.${ext}`;
            const codeFilePath = path.join(scriptExportDir, codeFileName);
            fs.writeFileSync(codeFilePath, sourceCode, 'utf-8');

            this._sendToolboxOutput(`✅ 已导出: ${scriptName} (${configFileName}, ${codeFileName})`);
            return true;
          } else {
            this._sendToolboxOutput(`❌ 导出源代码失败: ${scriptName} - 状态码: ${exportResult.status}`);
            return false;
          }
        } catch (error: any) {
          this._sendToolboxOutput(`❌ 导出异常: ${scriptName} - ${error.message}`);
          return false;
        }
      };

      // 分批并发执行导出（每批 MAX_CONCURRENT 个）
      for (let i = 0; i < totalCount; i += MAX_CONCURRENT) {
        const batch = scriptNames.slice(i, i + MAX_CONCURRENT);
        const batchResults = await Promise.all(
          batch.map((scriptInfo, idx) => exportSingleScript(scriptInfo, i + idx))
        );
        for (const success of batchResults) {
          if (success) successCount++; else failCount++;
        }
      }

      this._sendToolboxOutput(`\n🎉 导出完成！成功: ${successCount}, 失败: ${failCount}`);
      this._sendToolboxOutput(`📁 保存位置: ${exportDir}`);

      // 自动打包ZIP（仅当自动生成目录时有效，避免打包用户选中的根目录）
      const zipCfg = vscode.workspace.getConfiguration('maximoScript');
      if (zipCfg.get('extractZipEnabled', false) && autoCreateExportDir) {
        await this._zipExportDirectory(exportDir);
      }

    } catch (error: any) {
      logger.error(`[_extractScripts] 导出失败: ${error.message}`);
      this._sendToolboxOutput(`❌ 导出过程出错: ${error.message}`);
    } finally {
      this._panel.webview.postMessage({ command: 'extractScriptsComplete' });
    }
  }

  /**
   * 查询所有脚本
   */
  private async _queryScripts() {
    try {
      // 获取配置
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const authType = config.get<string>('authType', 'maxauth');
      const maxauth = config.get<string>('maxauth', '');
      const apiKey = config.get<string>('apiKey', '');
      
      if (!serverUrl) {
        this._panel.webview.postMessage({
          command: 'setScriptList',
          scripts: []
        });
        return;
      }
      
      if (authType === 'maxauth' && !maxauth) {
        this._panel.webview.postMessage({
          command: 'setScriptList',
          scripts: []
        });
        return;
      }
      
      if (authType === 'apikey' && !apiKey) {
        this._panel.webview.postMessage({
          command: 'setScriptList',
          scripts: []
        });
        return;
      }

      // 调用 SKS_GET_AUTOSCRIPTNAMES 获取所有脚本名称
      const scriptsUrl = `script/SKS_GET_AUTOSCRIPTNAMES`;
      
      const scriptsResult = await httpRequestToMaximo({
        url: scriptsUrl,
        method: 'GET',
        headers: {
          ...(authType === 'maxauth' ? { 'MAXAUTH': maxauth } : { 'apiKey': apiKey })
        }
      });

      if (scriptsResult.status !== 200 || !scriptsResult.data) {
        this._panel.webview.postMessage({
          command: 'setScriptList',
          scripts: []
        });
        return;
      }

      // 解析脚本名称列表
      let scriptNames: any[];
      if (Array.isArray(scriptsResult.data)) {
        scriptNames = scriptsResult.data;
      } else if (scriptsResult.data.member && Array.isArray(scriptsResult.data.member)) {
        scriptNames = scriptsResult.data.member;
      } else {
        this._panel.webview.postMessage({
          command: 'setScriptList',
          scripts: []
        });
        return;
      }

      // 提取脚本信息（只需要 autoscript 和 description）
      const scriptDetails: any[] = scriptNames.map((scriptInfo: any) => {
        return {
          AUTOSCRIPT: scriptInfo.autoScript || scriptInfo['oslc:autoscript'] || scriptInfo.autoscript || '',
          DESCRIPTION: scriptInfo.description || scriptInfo['oslc:description'] || ''
        };
      }).filter((script: any) => script.AUTOSCRIPT); // 过滤掉没有脚本名的项

      // 发送脚本列表到前端
      this._panel.webview.postMessage({
        command: 'setScriptList',
        scripts: scriptDetails
      });

    } catch (error: any) {
      logger.error(`[_queryScripts] 查询失败: ${error.message}`);
      this._panel.webview.postMessage({
        command: 'setScriptList',
        scripts: []
      });
    }
  }

  /**
   * Pull 单个脚本到本地目录
   */
  /**
   * 根据 JS 文件拉取自动化脚本（右键菜单入口）
   * 校验逻辑：
   *   1. 同目录下必须存在同名 .json 文件
   *   2. JSON 中 autoscript 属性必须与 JS 文件名一致
   * @param jsFilePath JS 文件路径
   * @param logger 日志输出通道
   */
  public static async pullScriptFromJs(jsFilePath: string, logger: vscode.LogOutputChannel): Promise<void> {
    try {
      if (!fs.existsSync(jsFilePath)) {
        vscode.window.showErrorMessage('文件不存在');
        return;
      }

      // 1. 从 JS 文件名获取脚本名（去掉扩展名）
      const scriptName = path.basename(jsFilePath, path.extname(jsFilePath));
      if (!scriptName) {
        vscode.window.showErrorMessage('无效的脚本文件名');
        return;
      }
      logger.info(`[pullScriptFromJs] 脚本名: ${scriptName}`);

      // 2. 检查同目录下是否存在同名 .json 文件
      const jsDir = path.dirname(jsFilePath);
      const jsonFilePath = path.join(jsDir, `${scriptName}.json`);
      if (!fs.existsSync(jsonFilePath)) {
        vscode.window.showErrorMessage(`未找到 ${scriptName}.json 配置文件，不是有效的自动化脚本`);
        return;
      }

      // 3. 解析 JSON，校验 autoscript 属性
      let jsonConfig: any;
      try {
        jsonConfig = JSON.parse(fs.readFileSync(jsonFilePath, 'utf-8'));
      } catch (parseErr: any) {
        vscode.window.showErrorMessage(`解析 ${scriptName}.json 失败: ${parseErr.message}`);
        return;
      }

      const jsonAutoScript = jsonConfig.autoscript || jsonConfig.AUTOSCRIPT;
      if (jsonAutoScript !== scriptName) {
        vscode.window.showErrorMessage(`JSON 配置的 autoscript(${jsonAutoScript || '空'}) 与 Pull 的自动化脚本(${scriptName})不符`);
        return;
      }
      logger.info(`[pullScriptFromJs] JSON 校验通过: autoscript=${jsonAutoScript}`);

      // 4. 校验通过，调用 Pull 逻辑（以配置的脚本存放目录为基准，由 _pullScript 自动追加 ibm_packagepath）
      const config = vscode.workspace.getConfiguration('maximoScript');
      const storagePath = config.get<string>('scriptStoragePath', 'masscript');
      await ConfigPanel._pullScript(scriptName, storagePath);

    } catch (error: any) {
      logger.error(`[pullScriptFromJs] Pull 自动化脚本失败: ${error.message}`);
      vscode.window.showErrorMessage(`Pull 自动化脚本失败: ${error.message}`);
    }
  }

  private static async _pullScript(scriptName: string, storagePath: string) {
    try {
      // 获取配置
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const authType = config.get<string>('authType', 'maxauth');
      const maxauth = config.get<string>('maxauth', '');
      const apiKey = config.get<string>('apiKey', '');
      
      if (!serverUrl) {
        vscode.window.showErrorMessage('请先在设置中配置服务器地址');
        return;
      }
      
      if (authType === 'maxauth' && !maxauth) {
        vscode.window.showErrorMessage('请先在设置中配置 MAXAUTH');
        return;
      }
      
      if (authType === 'apikey' && !apiKey) {
        vscode.window.showErrorMessage('请先在设置中配置 API Key');
        return;
      }

      // 获取工作区根目录
      const workspaceFolders = vscode.workspace.workspaceFolders;
      if (!workspaceFolders || workspaceFolders.length === 0) {
        vscode.window.showErrorMessage('未打开工作区');
        return;
      }

      const workspaceRoot = workspaceFolders[0].uri.fsPath;
      let targetDir = path.join(workspaceRoot, storagePath || 'masscript');

      // 先获取接口 JSON 数据（元数据）
      const metadataUrl = `script/SKS_GET_AUTOSCRIPTINFOBYNAME`;
      const metadataResult = await httpRequestToMaximo({
        url: metadataUrl,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        data: { 'AUTOSCRIPT': scriptName }
      });

      if (metadataResult.status !== 200 || !metadataResult.data) {
        vscode.window.showErrorMessage(`获取脚本元数据失败: ${scriptName}`);
        return;
      }

      // 解析返回的 JSON 数据
      let metadata: any;
      try {
        metadata = typeof metadataResult.data === 'string' ? JSON.parse(metadataResult.data) : metadataResult.data;
      } catch (parseErr: any) {
        vscode.window.showErrorMessage(`解析元数据失败: ${parseErr.message}`);
        return;
      }

      // 调试：打印实际响应结构
      logger.debug(`[_pullScript] 元数据响应: ${JSON.stringify(metadata, null, 2)}`);

      // SKS_GET_AUTOSCRIPTINFOBYNAME 返回格式: { code: 200, data: {...} }
      if (metadata.code !== 200 || !metadata.data) {
        vscode.window.showErrorMessage(`元数据响应错误: ${metadata.message || '未知错误'}\n响应数据: ${JSON.stringify(metadata)}`);
        return;
      }

      const scriptData = metadata.data;

      // 获取服务器版本号
      const serverVersion = scriptData.version || '';
      

      // 如果 ibm_packagepath 存在且不为空，则追加到目标目录
      const packagePath = scriptData.ibm_packagepath;
      if (packagePath && packagePath.trim() !== '') {
        // 将点号替换为斜杠（例如：com.example.script -> com/example/script）
        const packageDir = packagePath.replace(/\./g, '/');
        targetDir = path.join(targetDir, packageDir);
        logger.info(`[_pullScript] 使用 ibm_packagepath: ${packagePath}, 目标目录: ${targetDir}`);
      }

      // 读取本地版本号
      let localVersion = '';
      const localJsonFilePath = path.join(targetDir, `${scriptName}.json`);
      logger.debug(`[_pullScript] 本地 JSON 文件路径: ${localJsonFilePath}`)
      if (fs.existsSync(localJsonFilePath)) {
        try {
          const localJson = JSON.parse(fs.readFileSync(localJsonFilePath, 'utf-8'));
          localVersion = localJson.version || '';
        } catch (e) {
          logger.warn(`[_pullScript] 读取本地 JSON 文件失败: ${e}`);
        }
      }
      
      logger.info(`[_pullScript] 版本对比 - 服务器: ${serverVersion || '(无)'}, 本地: ${localVersion || '(无)'}`);

      // 检查服务器版本是否低于本地版本
      if (serverVersion && localVersion && ConfigPanel._compareVersions(serverVersion, localVersion) < 0) {
        logger.warn(`[_pullScript] ⚠️ 服务器版本 (${serverVersion}) 低于本地版本 (${localVersion})，本地可能有更新的修改`);

        // 拉取服务器脚本源代码（用于生成版本化文件）
        const srvExportUrl = `script/SKS_EXP_AUTOSCRIPTBYNAME`;
        const srvExportResult = await httpRequestToMaximo({
          url: srvExportUrl,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          data: { 'AUTOSCRIPT': scriptName }
        });

        if (srvExportResult.status === 200 && srvExportResult.data) {
          const srvSourceCode = typeof srvExportResult.data === 'string' ? srvExportResult.data : JSON.stringify(srvExportResult.data);
          
          // 确定文件扩展名
          const srvLang = (scriptData.SCRIPTLANGUAGE || 'javascript').toLowerCase();
          const srvExtMap: Record<string, string> = {
            'javascript': 'js', 'js': 'js', 'python': 'py', 'jython': 'py',
            'py': 'py', 'nashorn': 'js', 'ecmascript': 'js', 'mbr': 'py'
          };
          const srvExt = srvExtMap[srvLang] || 'js';
          
          // 保存为 脚本名-版本号.ext（服务器版本）
          const versionedFileName = `${scriptName}-${serverVersion}.${srvExt}`;
          const versionedFilePath = path.join(targetDir, versionedFileName);
          fs.writeFileSync(versionedFilePath, srvSourceCode, 'utf-8');
          logger.info(`[_pullScript] 已保存服务器版本脚本: ${versionedFilePath}`);

          // 左下角状态栏提示用户
          ConfigPanel.showVersionWarning(
            `服务器版本(${serverVersion})低于本地(${localVersion}) 已生成: ${versionedFileName} 点击查看`,
            versionedFilePath
          );
          vscode.window.showErrorMessage(
            `⚠️ 服务器版本(${serverVersion})低于本地版本(${localVersion})，已生成服务器版本文件: ${versionedFileName}，本地文件未被覆盖`
          );
          logger.info(`[_pullScript] 服务器版本低于本地版本，已生成版本化文件，跳过覆盖本地 JSON 和脚本文件`);
          // 服务器版本低于本地版本，不覆盖本地文件，直接返回
          return;
        } else {
          logger.warn(`[_pullScript] 拉取服务器脚本源代码失败，状态码: ${srvExportResult.status}`);
        }
      }

      // 确保目标目录存在
      if (!fs.existsSync(targetDir)) {
        fs.mkdirSync(targetDir, { recursive: true });
        logger.info(`[_pullScript] 创建目录: ${targetDir}`);
      }

      // 检查 JSON 文件是否已存在
      const jsonFilePath = path.join(targetDir, `${scriptName}.json`);
      const fileExists = fs.existsSync(jsonFilePath);

      if (fileExists) {
        // 询问是否覆盖
        const result = await vscode.window.showWarningMessage(
          `文件 ${scriptName}.json 已存在，是否覆盖？`,
          { modal: true },
          '覆盖',
          '取消'
        );
        
        if (result !== '覆盖') {
          logger.info(`[_pullScript] 用户取消覆盖: ${scriptName}`);
          return; // 用户取消
        }
      }

      // 用户同意后才将内容写入 JSON 文件
      fs.writeFileSync(jsonFilePath, JSON.stringify(scriptData, null, 2), 'utf-8');
      logger.info(`[_pullScript] 已保存 JSON 文件: ${jsonFilePath}`);

      // 再拉取脚本文件（源代码）

      // 调用 SKS_EXP_AUTOSCRIPTBYNAME 获取源代码
      const exportUrl = `script/SKS_EXP_AUTOSCRIPTBYNAME`;
      const exportResult = await httpRequestToMaximo({
        url: exportUrl,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        data: { 'AUTOSCRIPT': scriptName }
      });

      if (exportResult.status !== 200 || !exportResult.data) {
        vscode.window.showErrorMessage(`导出源代码失败: ${scriptName}`);
        return;
      }
      var sourceCode:string=""
      if(exportResult.data){
        // 获取源代码
        sourceCode = typeof exportResult.data === 'string' ? exportResult.data : JSON.stringify(exportResult.data);
      }

      // 确定文件扩展名
      const scriptLanguage = (scriptData.SCRIPTLANGUAGE || 'javascript').toLowerCase();
      const extMap: Record<string, string> = {
        'javascript': 'js',
        'js': 'js',
        'python': 'py',
        'jython': 'py',
        'py': 'py',
        'json': 'json',
        'nashorn': 'js',
        'ecmascript': 'js',
        'Nashorn': 'js',
        'MBR': 'py',
        'JavaScript': 'js',
        'JS': 'js',
        'ECMAScript': 'js'
      };
      const ext = extMap[scriptLanguage] || 'js';

      // 保存配置文件（JSON格式）
      const configFileName = `${scriptName}.json`;
      const configFilePath = path.join(targetDir, configFileName);
      fs.writeFileSync(configFilePath, JSON.stringify(scriptData, null, 2), 'utf-8');

      // 保存源代码文件
      const codeFileName = `${scriptName}.${ext}`;
      const codeFilePath = path.join(targetDir, codeFileName);
      fs.writeFileSync(codeFilePath, sourceCode, 'utf-8');

      // 显示成功消息并提供打开源代码文件的选项
      const action = await vscode.window.showInformationMessage(
        `✅ 脚本已导出: ${configFileName}, ${codeFileName}`,
        '打开源代码文件'
      );

      if (action === '打开源代码文件') {
        const doc = await vscode.workspace.openTextDocument(codeFilePath);
        await vscode.window.showTextDocument(doc);
      }

    } catch (error: any) {
      logger.error(`[_pullScript] 导出失败: ${error.message}`);
      vscode.window.showErrorMessage(`导出脚本失败: ${error.message}`);
    }
  }

  /**
   * 清除 Maximo 开发工具脚本
   */
  private async _clearScripts(jsonPath?: string) {
    try {
      this._sendToolboxOutput('🗑️ 开始清除 Maximo 脚本...');
      
      // 获取配置
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const authType = config.get<string>('authType', 'maxauth');
      const maxauth = config.get<string>('maxauth', '');
      const apiKey = config.get<string>('apiKey', '');
      const version = config.get<string>('version', '7.6');
      
      if (!serverUrl) {
        this._sendToolboxOutput('❌ 请先在设置中配置服务器地址');
        return;
      }
      
      if (authType === 'maxauth' && !maxauth) {
        this._sendToolboxOutput('❌ 请先在设置中配置 MAXAUTH');
        return;
      }
      
      if (authType === 'apikey' && !apiKey) {
        this._sendToolboxOutput('❌ 请先在设置中配置 API Key');
        return;
      }
      
      // 从 JSON 文件读取脚本列表
      let scriptsToDelete: string[] = [];
      
      if (jsonPath) {
        this._sendToolboxOutput(`📂 读取脚本列表文件: ${jsonPath}`);
        
        if (!fs.existsSync(jsonPath)) {
          this._sendToolboxOutput(`❌ JSON 文件不存在: ${jsonPath}`);
          return;
        }
        
        try {
          const jsonContent = fs.readFileSync(jsonPath, 'utf-8');
          scriptsToDelete = JSON.parse(jsonContent);
          
          if (!Array.isArray(scriptsToDelete)) {
            this._sendToolboxOutput('❌ JSON 文件格式错误：必须是数组');
            return;
          }
          
          this._sendToolboxOutput(`✅ 成功读取 ${scriptsToDelete.length} 个脚本名称`);
        } catch (error: any) {
          this._sendToolboxOutput(`❌ 解析 JSON 文件失败: ${error.message}`);
          return;
        }
      } else {
        this._sendToolboxOutput('❌ 请先选择包含脚本名称列表的 JSON 文件');
        vscode.window.showErrorMessage('请先选择包含脚本名称列表的 JSON 文件');
        return;
      }
      
      if (scriptsToDelete.length === 0) {
        this._sendToolboxOutput('⚠️ 脚本列表为空，无需删除');
        return;
      }
      
      this._sendToolboxOutput(`📋 找到 ${scriptsToDelete.length} 个脚本待删除`);
      
      let successCount = 0;
      let failCount = 0;
      
      for (let i = 0; i < scriptsToDelete.length; i++) {
        const scriptName = scriptsToDelete[i].trim();
        
        if (!scriptName) {
          continue;
        }
        
        try {
          this._sendToolboxOutput(`  [${i + 1}/${scriptsToDelete.length}] 正在删除: ${scriptName}`);
          
          // 构建 scriptId (Base64 编码)
          const scriptId = '_' + Buffer.from(scriptName).toString('base64');
          
          // 确定使用的 API 端点
          const isMaximo91 = version === '9.1';
          const apiEndpoint = isMaximo91 ? 'MXSCRIPT' : 'AUTOSCRIPT';
          const deleteUrl = `${serverUrl}/api/os/${apiEndpoint}/${scriptId}${isMaximo91 ? '?lean=1' : ''}`;
          
          const deleteResult = await httpRequestToMaximo({
            url: deleteUrl,
            method: 'DELETE',
            headers: {
              ...(authType === 'maxauth' ? { 'MAXAUTH': maxauth } : { 'apiKey': apiKey })
            }
          });
          
          if (deleteResult.status === 204 || deleteResult.status === 200) {
            successCount++;
            this._sendToolboxOutput(`  ✅ 删除成功: ${scriptName}`);
          } else {
            failCount++;
            this._sendToolboxOutput(`  ❌ 删除失败: ${scriptName} - HTTP ${deleteResult.status}`);
          }
        } catch (error: any) {
          failCount++;
          this._sendToolboxOutput(`  ❌ 删除 ${scriptName} 时出错: ${error.message}`);
        }
      }
      
      this._sendToolboxOutput(`\n🎉 清除脚本完成！成功: ${successCount}, 失败: ${failCount}`);
      
    } catch (error: any) {
      this._sendToolboxOutput(`❌ 清除过程出错: ${error.message}`);
      logger.error(`[ClearScripts] 清除失败: ${error.message}`);
    } finally {
      this._panel.webview.postMessage({ command: 'clearScriptsComplete' });
    }
  }

  // ==================== 日志管理相关方法 ====================

  /**
   * 加载本地日志配置
   */
  private async _loadLoggerConfig() {
    try {
      const configPath = this._getLoggerConfigPath();
      
      if (fs.existsSync(configPath)) {
        const content = fs.readFileSync(configPath, 'utf-8');
        const config = JSON.parse(content);
        this._panel.webview.postMessage({
          command: 'loggerConfigLoaded',
          config: config
        });
        logger.debug(`[Logger] 配置已加载: ${configPath}`);
      } else {
        // 文件不存在，返回空数组
        this._panel.webview.postMessage({
          command: 'loggerConfigLoaded',
          config: []
        });
        logger.debug('[Logger] 配置文件不存在，返回空配置');
      }
    } catch (error: any) {
      logger.error(`[Logger] 加载配置失败: ${error.message}`);
      this._panel.webview.postMessage({
        command: 'loggerConfigLoaded',
        config: [],
        error: error.message
      });
    }
  }

  /**
   * 保存日志配置到本地
   */
  private async _saveLoggerConfig(config: any[]) {
    try {
      const configPath = this._getLoggerConfigPath();
      const configDir = path.dirname(configPath);
      
      // 确保目录存在
      if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true });
      }
      
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
      logger.info(`[Logger] 配置已保存: ${configPath}`);
      
      this._panel.webview.postMessage({
        command: 'loggerConfigSaved',
        success: true
      });
    } catch (error: any) {
      logger.error(`[Logger] 保存配置失败: ${error.message}`);
      this._panel.webview.postMessage({
        command: 'loggerConfigSaved',
        success: false,
        error: error.message
      });
    }
  }

  /**
   * 查询日志级别
   */
  private async _queryLoggerLevel(loggers: any[]) {
    try {
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get('serverUrl', '');
      const authType = config.get('authType', 'maxauth');
      const maxauth = config.get('maxauth', '');
      const apiKey = config.get('apiKey', '');
      
      const result = await httpRequestToMaximo({
        url: 'script/SKS_LOGGER_LEVEL_QUERY',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        data: { loggers: loggers || [] }
      });
      
      if (result.status === 200 && result.data.success) {
        this._panel.webview.postMessage({
          command: 'loggerQueryResult',
          result: result.data.result
        });
        logger.info(`[Logger] 查询成功，返回 ${result.data.result?.length || 0} 条记录`);
      } else {
        throw new Error(result.data?.message || '查询失败');
      }
    } catch (error: any) {
      logger.error(`[Logger] 查询失败: ${error.message}`);
      this._panel.webview.postMessage({
        command: 'loggerQueryResult',
        result: [],
        error: error.message
      });
    }
  }

  /**
   * 更新日志级别
   */
  private async _updateLoggerLevel(loggers: any[]) {
    try {
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get('serverUrl', '');
      const authType = config.get('authType', 'maxauth');
      const maxauth = config.get('maxauth', '');
      const apiKey = config.get('apiKey', '');
      
      const result = await httpRequestToMaximo({
        url: 'script/SKS_LOGGER_LEVEL_UPDATE',
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        data: { loggers }
      });
      
      if (result.status === 200 && result.data.success) {
        this._panel.webview.postMessage({
          command: 'loggerUpdateResult',
          success: true,
          message: result.data.message || '日志级别更新成功',
          result: result.data.result
        });
        logger.info(`[Logger] 更新成功: ${result.data.message}`);
      } else {
        throw new Error(result.data?.message || '更新失败');
      }
    } catch (error: any) {
      logger.error(`[Logger] 更新失败: ${error.message}`);
      this._panel.webview.postMessage({
        command: 'loggerUpdateResult',
        success: false,
        message: error.message
      });
    }
  }

  /**
   * 获取日志配置文件路径
   */
  private _getLoggerConfigPath(): string {
    const homeDir = require('os').homedir();
    return path.join(homeDir, '.sks', 'maximo-script-helper', 'logger-config.json');
  }

  /**
   * 查看用户语言信息
   */
  private async _viewUserInfo(data: any) {
    try {
      const { serverUrl, authType, maxauth, apiKey, apiType } = data;
      
      if (!serverUrl) {
        vscode.window.showErrorMessage('请先配置服务器地址');
        return;
      }

      logger.info('[ViewUserInfo] 开始获取用户信息...');
      
      // 构建请求 URL
      const userInfoUrl = `script/SKS_CURRENT_USER_INFO`;
      
      // 构建请求头
      const headers: Record<string, string> = {
        'Accept': '*/*',
        'x-method-override': 'GET'
      };
      
      // 添加认证信息
      if (authType === 'maxauth' && maxauth) {
        headers['MAXAUTH'] = maxauth;
      } else if (authType === 'apikey' && apiKey) {
        headers['apiKey'] = apiKey;
      } else {
        vscode.window.showErrorMessage('请先配置认证信息（MAXAUTH 或 API Key）');
        return;
      }
      
      logger.info(`[ViewUserInfo] 请求 URL: ${userInfoUrl}`);
      
      // 发送请求
      const response = await httpRequestToMaximo({
        method: 'POST',
        url: userInfoUrl,
        headers: headers,
        serverUrl: serverUrl,
        authTypeIn: authType,
        maxauth: maxauth,
        apiKey: apiKey,
        logger: logger
      });
      
      if (response.status !== 200) {
        throw new Error(`HTTP ${response.status}`);
      }
      
      const responseData = response.data;
      // logger.info('[ViewUserInfo] 响应数据:', JSON.stringify(responseData, null, 2));
      
      // 检查响应状态
      if (responseData.status !== 'success') {
        throw new Error(responseData.message || '获取用户信息失败');
      }
      
      // 发送数据到前端显示
      this._panel.webview.postMessage({
        command: 'showUserInfo',
        data: responseData.data
      });
      
      logger.info('[ViewUserInfo] 用户信息已发送到前端');
      
    } catch (error: any) {
      logger.error(`[ViewUserInfo] 获取用户信息失败: ${error.message}`);
      vscode.window.showErrorMessage(`获取用户信息失败: ${error.message}`);
    }
  }

  /**
   * 获取 MAXOBJECT 配置文件路径
   */
  private _getMaxobjectConfigPath(): string {
    const homeDir = require('os').homedir();
    return path.join(homeDir, '.sks', 'maximo-script-helper', 'exp_maxobject_config.json');
  }

  /**
   * 确保 MAXOBJECT 配置文件存在，不存在则从模板复制
   */
  private _ensureMaxobjectConfig(): string {
    const configPath = this._getMaxobjectConfigPath();
    const configDir = path.dirname(configPath);

    if (!fs.existsSync(configDir)) {
      fs.mkdirSync(configDir, { recursive: true });
    }

    if (!fs.existsSync(configPath)) {
      const templatePath = path.join(this._extensionUri.fsPath, 'template', 'plguin', 'exp_maxobject_config.json');
      if (fs.existsSync(templatePath)) {
        fs.copyFileSync(templatePath, configPath);
        logger.info(`[MaxobjectConfig] 已从模板复制配置文件: ${configPath}`);
      } else {
        const defaultConfig = {
          onlyInclude: false,
          includeMaxobjects: [],
          ignoreMaxobjects: []
        };
        fs.writeFileSync(configPath, JSON.stringify(defaultConfig, null, 2), 'utf-8');
        logger.info(`[MaxobjectConfig] 已创建默认配置文件: ${configPath}`);
      }
    }

    return configPath;
  }

  /**
   * 读取 MAXOBJECT 配置
   */
  private _readMaxobjectConfig(): any {
    const configPath = this._ensureMaxobjectConfig();
    try {
      const content = fs.readFileSync(configPath, 'utf-8');
      return JSON.parse(content);
    } catch (error: any) {
      logger.error(`[MaxobjectConfig] 读取配置失败: ${error.message}`);
      return { onlyInclude: false, includeMaxobjects: [], ignoreMaxobjects: [] };
    }
  }

  /**
   * 打开 MAXOBJECT 配置文件
   */
  private async _openMaxobjectConfig() {
    try {
      const configPath = this._ensureMaxobjectConfig();
      const uri = vscode.Uri.file(configPath);
      const doc = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(doc, { preview: false });
      logger.info(`[OpenMaxobjectConfig] 已打开配置文件: ${configPath}`);
    } catch (error: any) {
      logger.error(`[OpenMaxobjectConfig] 打开配置文件失败: ${error.message}`);
      vscode.window.showErrorMessage(`打开配置文件失败: ${error.message}`);
    }
  }

  /**
   * 选择导出 MAXOBJECT 目录
   */
  private async _selectDirectoryForExtractMaxobject() {
    const result = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: '选择导出目录'
    });

    if (result && result.length > 0) {
      const exportPath = result[0].fsPath;
      
      const config = vscode.workspace.getConfiguration('maximoScript');
      await config.update('exportMaxobjectDirectory', exportPath, vscode.ConfigurationTarget.Global);
      
      logger.info(`[ExportMaxobjectDirectory] 导出MAXOBJECT目录已保存: ${exportPath}`);
      
      this._panel.webview.postMessage({
        command: 'setExtractMaxobjectDirectoryPath',
        path: exportPath
      });
      
      this._panel.webview.postMessage({
        command: 'showMessage',
        type: 'success',
        text: '导出目录已保存'
      });
    }
  }

  /**
   * 导出 MAXOBJECT
   */
  private async _extractMaxobject(directoryPath: string, autoCreateExportDir: boolean = true) {
    try {
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const maxobjectSimpleMode = config.get<boolean>('maxobjectSimpleMode', false);
      
      this._sendToolboxOutput(`📦 开始导出 MAXOBJECT...${maxobjectSimpleMode ? '（精简模式）' : '（完整模式）'}`);
      
      if (!serverUrl) {
        this._sendToolboxOutput('❌ 请先在设置中配置服务器地址');
        return;
      }

      if (!ConfigPanel.checkConfig()) {
        this._sendToolboxOutput('❌ 配置不完整，请先在配置面板中设置服务器信息');
        return;
      }

      let exportDir: string;
      if (autoCreateExportDir) {
        const now = new Date();
        const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
        const backupDirName = `maxobject_backup_${dateStr}`;
        exportDir = path.join(directoryPath, backupDirName);
        this._sendToolboxOutput(`📁 导出目录: ${exportDir}（自动生成）`);
      } else {
        exportDir = directoryPath;
        this._sendToolboxOutput(`📁 导出目录: ${exportDir}`);
      }

      if (!fs.existsSync(exportDir)) {
        fs.mkdirSync(exportDir, { recursive: true });
      }

      this._sendToolboxOutput('\n📋 正在获取 MAXOBJECT 列表...');
      const maxobjectUrl = `script/SKS_GET_MAXOBJECTNAMES`;
      
      const maxobjectResult = await httpRequestToMaximo({
        url: maxobjectUrl,
        method: 'GET'
      });

      if (maxobjectResult.status !== 200 || !maxobjectResult.data) {
        this._sendToolboxOutput(`❌ 获取 MAXOBJECT 列表失败: HTTP ${maxobjectResult.status}`);
        return;
      }

      let allObjects: any[];
      if (Array.isArray(maxobjectResult.data)) {
        allObjects = maxobjectResult.data;
      } else if (maxobjectResult.data.member && Array.isArray(maxobjectResult.data.member)) {
        allObjects = maxobjectResult.data.member;
      } else {
        this._sendToolboxOutput('❌ MAXOBJECT 列表格式不正确');
        return;
      }

      this._sendToolboxOutput(`✅ 共获取到 ${allObjects.length} 个 MAXOBJECT`);

      const maxobjectConfig = this._readMaxobjectConfig();
      const onlyInclude = maxobjectConfig.onlyInclude || false;
      const includeMaxobjects = maxobjectConfig.includeMaxobjects || [];
      const ignoreMaxobjects = new Set(maxobjectConfig.ignoreMaxobjects || []);

      let targetObjects: any[];
      
      if (onlyInclude) {
        const includeSet = new Set(includeMaxobjects.map((n: string) => n.toUpperCase()));
        targetObjects = allObjects.filter(obj => {
          const name = obj.objectName || obj.OBJECTNAME || '';
          return includeSet.has(name.toUpperCase()) && !ignoreMaxobjects.has(name.toUpperCase());
        });
        this._sendToolboxOutput(`📌 模式: 仅包含 includeMaxobjects 中的对象，过滤后共 ${targetObjects.length} 个`);
      } else {
        targetObjects = allObjects.filter(obj => {
          const name = obj.objectName || obj.OBJECTNAME || '';
          return !ignoreMaxobjects.has(name.toUpperCase());
        });
        this._sendToolboxOutput(`📌 模式: 全部导出（排除 ignoreMaxobjects 中的），过滤后共 ${targetObjects.length} 个`);
      }

      if (targetObjects.length === 0) {
        this._sendToolboxOutput('⚠️ 没有需要导出的对象');
        return;
      }

      const maxobjectConfig2 = vscode.workspace.getConfiguration('maximoScript');
      const concurrency = maxobjectConfig2.get('extractMaxobjectThreadCount', 5);
      let successCount = 0;
      let failCount = 0;
      let currentIndex = 0;
      const total = targetObjects.length;

      this._sendToolboxOutput(`\n🚀 开始导出，并发数: ${concurrency}`);

      const exportSingle = async (obj: any, index: number): Promise<boolean> => {
        const objectName = obj.objectName || obj.OBJECTNAME || '';
        const description = obj.description || obj.DESCRIPTION || '';

        try {
          this._sendToolboxOutput(`[${index + 1}/${total}] 正在导出: ${objectName}${description ? ` (${description})` : ''}`);

          const exportUrl = `script/SKS_EXPORT_DBCONFIG`;
          const exportResult = await httpRequestToMaximo({
            url: exportUrl,
            method: 'POST',
            headers: {
              'Content-Type': 'application/json'
            },
            data: { objectNames: [objectName], ...(maxobjectSimpleMode ? { ignoreDefVal: true } : {}) }
          });

          if (exportResult.status !== 200 || !exportResult.data) {
            this._sendToolboxOutput(`  ❌ 导出失败: ${objectName} - HTTP ${exportResult.status}`);
            return false;
          }

          let responseData = exportResult.data;
          if (typeof responseData === 'string') {
            try {
              responseData = JSON.parse(responseData);
            } catch (e) {
              this._sendToolboxOutput(`  ⚠️ ${objectName} 返回数据不是 JSON，跳过`);
              return false;
            }
          }

          const fileName = `DBCONFIG_${objectName}.json`;
          const filePath = path.join(exportDir, fileName);
          fs.writeFileSync(filePath, JSON.stringify(responseData, null, 2), 'utf-8');
          
          this._sendToolboxOutput(`  ✅ 已保存: ${fileName}`);
          return true;

        } catch (error: any) {
          this._sendToolboxOutput(`  ❌ 导出异常: ${objectName} - ${error.message}`);
          logger.error(`[ExtractMaxobject] 导出 ${objectName} 失败: ${error.message}`);
          return false;
        }
      };

      const workers = Array.from({ length: Math.min(concurrency, total) }, async (_, workerId) => {
        while (true) {
          const index = currentIndex++;
          if (index >= total) break;
          
          const success = await exportSingle(targetObjects[index], index);
          if (success) {
            successCount++;
          } else {
            failCount++;
          }
        }
      });

      await Promise.all(workers);

      this._sendToolboxOutput(`\n🎉 导出完成！成功: ${successCount}, 失败: ${failCount}`);
      this._sendToolboxOutput(`📁 保存位置: ${exportDir}`);

      // 自动打包ZIP（仅当自动生成目录时有效）
      const zipCfg2 = vscode.workspace.getConfiguration('maximoScript');
      if (zipCfg2.get('extractMaxobjectZipEnabled', false) && autoCreateExportDir) {
        await this._zipExportDirectory(exportDir);
      }

    } catch (error: any) {
      this._sendToolboxOutput(`❌ 导出过程出错: ${error.message}`);
      logger.error(`[ExtractMaxobject] 导出失败: ${error.message}`);
    } finally {
      this._panel.webview.postMessage({ command: 'extractMaxobjectComplete' });
    }
  }

  /**
   * 打包导出目录为ZIP文件（使用PowerShell Compress-Archive）
   */
  private async _zipExportDirectory(exportDir: string): Promise<string | null> {
    try {
      const zipFileName = path.basename(exportDir) + '.zip';
      const zipFilePath = path.join(path.dirname(exportDir), zipFileName);
      
      const { exec } = require('child_process');
      const escapedDir = exportDir.replace(/'/g, "''");
      const escapedZip = zipFilePath.replace(/'/g, "''");
      
      this._sendToolboxOutput(`📦 正在打包为ZIP: ${zipFileName}`);
      
      await new Promise<void>((resolve, reject) => {
        exec(
          `powershell -NoProfile -Command "Compress-Archive -Path '${escapedDir}\\*' -DestinationPath '${escapedZip}' -Force"`,
          { timeout: 300000 },
          (error: any, stdout: string, stderr: string) => {
            if (error) {
              reject(new Error(stderr || error.message));
            } else {
              resolve();
            }
          }
        );
      });
      
      this._sendToolboxOutput(`✅ 打包完成: ${zipFilePath}`);
      
      // 打包成功后删除源目录
      try {
        fs.rmSync(exportDir, { recursive: true, force: true });
        this._sendToolboxOutput(`🗑️ 已删除源目录: ${exportDir}`);
      } catch (deleteErr: any) {
        this._sendToolboxOutput(`⚠️ 删除源目录失败: ${deleteErr.message}`);
      }
      
      return zipFilePath;
    } catch (error: any) {
      this._sendToolboxOutput(`❌ 打包ZIP失败: ${error.message}`);
      logger.error(`[_zipExportDirectory] 打包失败: ${error.message}`);
      return null;
    }
  }

  /**
   * 选择消息导出目录
   */
  private async _selectDirectoryForExtractMessage() {
    const result = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: '选择导出目录'
    });

    if (result && result.length > 0) {
      const exportPath = result[0].fsPath;
      
      const config = vscode.workspace.getConfiguration('maximoScript');
      await config.update('exportMessageDirectory', exportPath, vscode.ConfigurationTarget.Global);
      
      logger.info(`[ExportMessageDirectory] 消息导出目录已保存: ${exportPath}`);
      
      this._panel.webview.postMessage({
        command: 'setExtractMessageDirectoryPath',
        path: exportPath
      });
      
      this._panel.webview.postMessage({
        command: 'showMessage',
        type: 'success',
        text: '消息导出目录已保存'
      });
    }
  }

  /**
   * 选择域导出目录
   */
  private async _selectDirectoryForExtractDomain() {
    const result = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: '选择导出目录'
    });

    if (result && result.length > 0) {
      const exportPath = result[0].fsPath;
      
      const config = vscode.workspace.getConfiguration('maximoScript');
      await config.update('exportDomainDirectory', exportPath, vscode.ConfigurationTarget.Global);
      
      logger.info(`[ExportDomainDirectory] 域导出目录已保存: ${exportPath}`);
      
      this._panel.webview.postMessage({
        command: 'setExtractDomainDirectoryPath',
        path: exportPath
      });
      
      this._panel.webview.postMessage({
        command: 'showMessage',
        type: 'success',
        text: '域导出目录已保存'
      });
    }
  }

  /**
   * 选择条件表达式导出目录
   */
  private async _selectDirectoryForExtractCondition() {
    const result = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: '选择导出目录'
    });

    if (result && result.length > 0) {
      const exportPath = result[0].fsPath;
      
      const config = vscode.workspace.getConfiguration('maximoScript');
      await config.update('exportConditionDirectory', exportPath, vscode.ConfigurationTarget.Global);
      
      logger.info(`[ExportConditionDirectory] 条件表达式导出目录已保存: ${exportPath}`);
      
      this._panel.webview.postMessage({
        command: 'setExtractConditionDirectoryPath',
        path: exportPath
      });
      
      this._panel.webview.postMessage({
        command: 'showMessage',
        type: 'success',
        text: '条件表达式导出目录已保存'
      });
    }
  }

  /**
   * 选择对象结构导出目录
   */
  private async _selectDirectoryForExtractIntObject() {
    const result = await vscode.window.showOpenDialog({
      canSelectFiles: false,
      canSelectFolders: true,
      canSelectMany: false,
      openLabel: '选择导出目录'
    });

    if (result && result.length > 0) {
      const exportPath = result[0].fsPath;
      
      const config = vscode.workspace.getConfiguration('maximoScript');
      await config.update('exportIntObjectDirectory', exportPath, vscode.ConfigurationTarget.Global);
      
      logger.info(`[ExportIntObjectDirectory] 对象结构导出目录已保存: ${exportPath}`);
      
      this._panel.webview.postMessage({
        command: 'setExtractIntObjectDirectoryPath',
        path: exportPath
      });
      
      this._panel.webview.postMessage({
        command: 'showMessage',
        type: 'success',
        text: '对象结构导出目录已保存'
      });
    }
  }

  /**
   * 消息导出（通过 SKS_EXPORT_MESSAGES 接口）
   */
  private async _extractMessages(directoryPath: string, autoCreateExportDir: boolean = true) {
    try {
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const pageSize = config.get<number>('exportMessagePageSize', 5000);
      const ignoreDefVal = config.get<boolean>('exportMessageIgnoreDefVal', false);
      const threadCount = config.get<number>('exportMessageThreadCount', 5);
      const langcode = config.get<string>('langcode', 'EN');
      
      this._sendToolboxOutput(`📦 开始导出 MAXMESSAGES 消息...${ignoreDefVal ? '（精简模式）' : '（完整模式）'}`);
      this._sendToolboxOutput(`📋 分页大小: ${pageSize}, 语言: ${langcode}`);
      
      if (!serverUrl) {
        this._sendToolboxOutput('❌ 请先在设置中配置服务器地址');
        return;
      }

      if (!ConfigPanel.checkConfig()) {
        this._sendToolboxOutput('❌ 配置不完整，请先在配置面板中设置服务器信息');
        return;
      }

      let exportDir: string;
      if (autoCreateExportDir) {
        const now = new Date();
        const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
        const backupDirName = `messages_backup_${dateStr}`;
        exportDir = path.join(directoryPath, backupDirName);
        this._sendToolboxOutput(`📁 导出目录: ${exportDir}（自动生成）`);
      } else {
        exportDir = directoryPath;
        this._sendToolboxOutput(`📁 导出目录: ${exportDir}`);
      }

      if (!fs.existsSync(exportDir)) {
        fs.mkdirSync(exportDir, { recursive: true });
      }

      // 步骤1: 发送请求获取总记录数
      this._sendToolboxOutput('\n📊 正在获取消息总数...');
      
      const countUrl = `script/SKS_EXPORT_MESSAGES?_langcode=${langcode}&ignoreDefVal=${ignoreDefVal}&pageNum=1&pageSize=1`;
      const countResult = await httpRequestToMaximo({
        url: countUrl,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        data: { filterMode: 'where', where: '1=1' }
      });

      if (countResult.status !== 200 || !countResult.data) {
        this._sendToolboxOutput(`❌ 获取消息总数失败: HTTP ${countResult.status}`);
        return;
      }

      let countData = countResult.data;
      if (typeof countData === 'string') {
        try { countData = JSON.parse(countData); } catch (e) { }
      }

      if (countData.status === 'error') {
        this._sendToolboxOutput(`❌ 获取消息总数失败: ${countData.message || '未知错误'}`);
        return;
      }

      const totalRecords = countData.total || 0;
      if (totalRecords === 0) {
        this._sendToolboxOutput('⚠️ 没有需要导出的消息记录');
        return;
      }

      const totalPages = Math.ceil(totalRecords / pageSize);
      this._sendToolboxOutput(`✅ 共 ${totalRecords} 条消息，分 ${totalPages} 页导出（每页 ${pageSize} 条）`);

      let successCount = 0;
      let failCount = 0;

      const maxConcurrent = Math.min(threadCount, totalPages);
      this._sendToolboxOutput(`\n🚀 开始导出，并发数: ${maxConcurrent}`);

      const pageList = Array.from({ length: totalPages }, (_, i) => i + 1);
      let currentIndex = 0;

      const exportSinglePage = async (): Promise<boolean> => {
        const pageNum = currentIndex++;
        if (pageNum >= totalPages) return false;
        const page = pageList[pageNum];
        
        try {
          this._sendToolboxOutput(`[${page}/${totalPages}] 正在导出第 ${page} 页...`);
          
          const exportUrl = `script/SKS_EXPORT_MESSAGES?_langcode=${langcode}&ignoreDefVal=${ignoreDefVal}&pageNum=${page}&pageSize=${pageSize}`;
          const exportResult = await httpRequestToMaximo({
            url: exportUrl,
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            data: { filterMode: 'where', where: '1=1' }
          });

          if (exportResult.status !== 200 || !exportResult.data) {
            this._sendToolboxOutput(`  ❌ 第 ${page} 页导出失败: HTTP ${exportResult.status}`);
            return false;
          }

          let responseData = exportResult.data;
          if (typeof responseData === 'string') {
            try { responseData = JSON.parse(responseData); } catch (e) { }
          }

          if (responseData.status === 'error') {
            this._sendToolboxOutput(`  ❌ 第 ${page} 页导出失败: ${responseData.message || '未知错误'}`);
            return false;
          }

          const fileName = `messages_page_${page}.json`;
          const filePath = path.join(exportDir, fileName);
          fs.writeFileSync(filePath, JSON.stringify(responseData, null, 2), 'utf-8');
          
          const recordCount = responseData.messages ? responseData.messages.length : 0;
          this._sendToolboxOutput(`  ✅ 已保存: ${fileName}（${recordCount} 条记录）`);
          return true;

        } catch (error: any) {
          this._sendToolboxOutput(`  ❌ 第 ${page} 页导出异常: ${error.message}`);
          logger.error(`[ExtractMessages] 第 ${page} 页导出失败: ${error.message}`);
          return false;
        }
      };

      const workers = Array.from({ length: maxConcurrent }, async () => {
        while (true) {
          const result = await exportSinglePage();
          if (result === false) break;
          if (result) successCount++;
          else failCount++;
        }
      });

      await Promise.all(workers);

      this._sendToolboxOutput(`\n🎉 导出完成！成功: ${successCount} 页, 失败: ${failCount} 页`);
      this._sendToolboxOutput(`📁 保存位置: ${exportDir}`);

      const zipCfg = vscode.workspace.getConfiguration('maximoScript');
      if (zipCfg.get('exportMessageZipEnabled', false) && autoCreateExportDir) {
        await this._zipExportDirectory(exportDir);
      }

    } catch (error: any) {
      this._sendToolboxOutput(`❌ 导出过程出错: ${error.message}`);
      logger.error(`[ExtractMessages] 导出失败: ${error.message}`);
    } finally {
      this._panel.webview.postMessage({ command: 'extractMessageComplete' });
    }
  }

  /**
   * 域导出（通过 SKS.AUTOSCRIPT.OBJECTS?_type=domains 接口，一次性导出全部，单个文件）
   */
  private async _extractDomains(directoryPath: string, autoCreateExportDir: boolean = true) {
    try {
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const ignoreDefVal = config.get<boolean>('exportDomainIgnoreDefVal', false);
      const langcode = config.get<string>('langcode', 'EN');
      
      this._sendToolboxOutput(`🏷️ 开始导出 MAXDOMAIN 域定义...${ignoreDefVal ? '（精简模式）' : '（完整模式）'}`);
      this._sendToolboxOutput(`📋 语言: ${langcode}`);
      
      if (!serverUrl) {
        this._sendToolboxOutput('❌ 请先在设置中配置服务器地址');
        return;
      }

      if (!ConfigPanel.checkConfig()) {
        this._sendToolboxOutput('❌ 配置不完整，请先在配置面板中设置服务器信息');
        return;
      }

      let exportDir: string;
      if (autoCreateExportDir) {
        const now = new Date();
        const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
        const backupDirName = `domains_backup_${dateStr}`;
        exportDir = path.join(directoryPath, backupDirName);
        this._sendToolboxOutput(`📁 导出目录: ${exportDir}（自动生成）`);
      } else {
        exportDir = directoryPath;
        this._sendToolboxOutput(`📁 导出目录: ${exportDir}`);
      }

      if (!fs.existsSync(exportDir)) {
        fs.mkdirSync(exportDir, { recursive: true });
      }

      // 一次性导出全部域定义（不分页，导出为单个 JSON 文件）
      this._sendToolboxOutput('\n📊 正在导出域定义（一次性导出全部）...');
      
      const exportUrl = `script/SKS.AUTOSCRIPT.OBJECTS?_langcode=${langcode}&_action=export&_type=domains&apiType=exp&ignoreDefVal=${ignoreDefVal}`;
      const exportResult = await httpRequestToMaximo({
        url: exportUrl,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        data: { where: '1=1' },
        timeout: EXPORT_REQUEST_TIMEOUT_MS
      });
      
      if (exportResult.status !== 200 || !exportResult.data) {
        this._sendToolboxOutput(`❌ 导出域定义失败: HTTP ${exportResult.status}`);
        return;
      }
      
      let responseData = exportResult.data;
      if (typeof responseData === 'string') {
        try { responseData = JSON.parse(responseData); } catch (e) { }
      }
      
      if (responseData.status === 'error') {
        this._sendToolboxOutput(`❌ 导出域定义失败: ${responseData.message || '未知错误'}`);
        return;
      }
      
      const domains = responseData.domains || [];
      if (domains.length === 0) {
        this._sendToolboxOutput('⚠️ 没有需要导出的域定义记录');
        return;
      }
      
      const fileName = 'domains.json';
      const filePath = path.join(exportDir, fileName);
      fs.writeFileSync(filePath, JSON.stringify(responseData, null, 2), 'utf-8');
      
      this._sendToolboxOutput(`\n🎉 导出完成！共 ${domains.length} 条域定义`);
      this._sendToolboxOutput(`  ✅ 已保存: ${fileName}（${domains.length} 条记录）`);
      this._sendToolboxOutput(`📁 保存位置: ${exportDir}`);

      const zipCfg = vscode.workspace.getConfiguration('maximoScript');
      if (zipCfg.get('exportDomainZipEnabled', false) && autoCreateExportDir) {
        await this._zipExportDirectory(exportDir);
      }

    } catch (error: any) {
      this._sendToolboxOutput(`❌ 导出过程出错: ${error.message}`);
      logger.error(`[ExtractDomains] 导出失败: ${error.message}`);
    } finally {
      this._panel.webview.postMessage({ command: 'extractDomainComplete' });
    }
  }

  /**
   * 条件表达式管理器导出（通过 SKS_CONDITION_MANAGE 接口）
   */
  private async _extractConditions(directoryPath: string, where: string, autoCreateExportDir: boolean = true) {
    try {
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const langcode = config.get<string>('langcode', 'EN');
      const whereClause = (where || '1=1').trim();

      this._sendToolboxOutput('🧪 开始导出条件表达式...');
      this._sendToolboxOutput(`🔍 where: ${whereClause}, 语言: ${langcode}`);

      if (!serverUrl) {
        this._sendToolboxOutput('❌ 请先在设置中配置服务器地址');
        return;
      }

      if (!ConfigPanel.checkConfig()) {
        this._sendToolboxOutput('❌ 配置不完整，请先在配置面板中设置服务器信息');
        return;
      }

      let exportDir: string;
      if (autoCreateExportDir) {
        const now = new Date();
        const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
        const backupDirName = `condition_backup_${dateStr}`;
        exportDir = path.join(directoryPath, backupDirName);
        this._sendToolboxOutput(`📁 导出目录: ${exportDir}（自动生成）`);
      } else {
        exportDir = directoryPath;
        this._sendToolboxOutput(`📁 导出目录: ${exportDir}`);
      }

      if (!fs.existsSync(exportDir)) {
        fs.mkdirSync(exportDir, { recursive: true });
      }

      const exportUrl = `script/SKS_CONDITION_MANAGE?_action=export&_langcode=${langcode}&ignoreDefVal=false`;
      const exportResult = await httpRequestToMaximo({
        url: exportUrl,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        data: { where: whereClause }
      });

      if (exportResult.status !== 200 || !exportResult.data) {
        this._sendToolboxOutput(`❌ 导出条件表达式失败: HTTP ${exportResult.status}`);
        return;
      }

      let responseData = exportResult.data;
      if (typeof responseData === 'string') {
        try { responseData = JSON.parse(responseData); } catch (e) { }
      }

      if (responseData.status === 'error') {
        this._sendToolboxOutput(`❌ 导出条件表达式失败: ${responseData.message || '未知错误'}`);
        return;
      }

      const conditions = responseData.conditions || [];
      if (conditions.length === 0) {
        this._sendToolboxOutput('⚠️ 没有符合 where 条件的条件表达式记录');
        return;
      }

      const fileName = 'conditions.json';
      const filePath = path.join(exportDir, fileName);
      fs.writeFileSync(filePath, JSON.stringify(responseData, null, 2), 'utf-8');

      this._sendToolboxOutput(`✅ 已保存: ${fileName}（${conditions.length} 条条件表达式）`);
      this._sendToolboxOutput(`📁 保存位置: ${exportDir}`);
      this._sendToolboxOutput('📝 恢复方法: 将该文件内容 POST 到 SKS_CONDITION_MANAGE?_action=deploy 可批量导入');

    } catch (error: any) {
      this._sendToolboxOutput(`❌ 导出过程出错: ${error.message}`);
      logger.error(`[ExtractConditions] 导出失败: ${error.message}`);
    } finally {
      this._panel.webview.postMessage({ command: 'extractConditionComplete' });
    }
  }

  /**
   * 对象结构导出（通过 SKS.AUTOSCRIPT.OBJECTS?_type=integrationobjects 接口）
   */
  private async _extractIntObjects(directoryPath: string, where: string, autoCreateExportDir: boolean = true) {
    try {
      const config = vscode.workspace.getConfiguration('maximoScript');
      const serverUrl = config.get<string>('serverUrl', '');
      const langcode = config.get<string>('langcode', 'EN');
      const ignoreDefVal = config.get<boolean>('exportIntObjectIgnoreDefVal', false);
      const whereClause = (where || '1=1').trim();

      this._sendToolboxOutput(`🧩 开始导出对象结构...${ignoreDefVal ? '（精简模式）' : '（完整模式）'}`);
      this._sendToolboxOutput(`🔍 where: ${whereClause}, 语言: ${langcode}`);

      if (!serverUrl) {
        this._sendToolboxOutput('❌ 请先在设置中配置服务器地址');
        return;
      }

      if (!ConfigPanel.checkConfig()) {
        this._sendToolboxOutput('❌ 配置不完整，请先在配置面板中设置服务器信息');
        return;
      }

      let exportDir: string;
      if (autoCreateExportDir) {
        const now = new Date();
        const dateStr = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}_${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
        const backupDirName = `intobject_backup_${dateStr}`;
        exportDir = path.join(directoryPath, backupDirName);
        this._sendToolboxOutput(`📁 导出目录: ${exportDir}（自动生成）`);
      } else {
        exportDir = directoryPath;
        this._sendToolboxOutput(`📁 导出目录: ${exportDir}`);
      }

      if (!fs.existsSync(exportDir)) {
        fs.mkdirSync(exportDir, { recursive: true });
      }

      const exportUrl = `script/SKS.AUTOSCRIPT.OBJECTS?_langcode=${langcode}&ignoreDefVal=${ignoreDefVal}&_type=integrationobjects&_action=export`;
      const exportResult = await httpRequestToMaximo({
        url: exportUrl,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        data: { where: whereClause }
      });

      if (exportResult.status !== 200 || !exportResult.data) {
        this._sendToolboxOutput(`❌ 导出对象结构失败: HTTP ${exportResult.status}`);
        return;
      }

      let responseData = exportResult.data;
      if (typeof responseData === 'string') {
        try { responseData = JSON.parse(responseData); } catch (e) { }
      }

      if (responseData.status === 'error') {
        this._sendToolboxOutput(`❌ 导出对象结构失败: ${responseData.message || '未知错误'}`);
        return;
      }

      const intObjects = responseData.integrationobjects || [];
      if (intObjects.length === 0) {
        this._sendToolboxOutput('⚠️ 没有符合 where 条件的对象结构记录');
        return;
      }

      const fileName = 'integrationobjects.json';
      const filePath = path.join(exportDir, fileName);
      fs.writeFileSync(filePath, JSON.stringify(responseData, null, 2), 'utf-8');

      this._sendToolboxOutput(`✅ 已保存: ${fileName}（${intObjects.length} 个对象结构）`);
      this._sendToolboxOutput(`📁 保存位置: ${exportDir}`);
      this._sendToolboxOutput('📝 恢复方法: 将该文件内容 POST 到 SKS.AUTOSCRIPT.OBJECTS?_type=integrationobjects&_action=import 可批量导入');

      const zipCfg = vscode.workspace.getConfiguration('maximoScript');
      if (zipCfg.get('exportIntObjectZipEnabled', true) && autoCreateExportDir) {
        await this._zipExportDirectory(exportDir);
      }

    } catch (error: any) {
      this._sendToolboxOutput(`❌ 导出过程出错: ${error.message}`);
      logger.error(`[ExtractIntObjects] 导出失败: ${error.message}`);
    } finally {
      this._panel.webview.postMessage({ command: 'extractIntObjectComplete' });
    }
  }

  /**
   * 获取计划导出配置文件路径
   */
  private _getScheduledExportConfigPath(): string {
    const homeDir = process.env.USERPROFILE || process.env.HOME || '~';
    const configDir = path.join(homeDir, '.sks', 'maximo-script-helper');
    if (!fs.existsSync(configDir)) {
      fs.mkdirSync(configDir, { recursive: true });
    }
    return path.join(configDir, 'scheduledExportConfig.json');
  }

  /**
   * 保存计划导出配置
   */
  private async _saveScheduledExportConfig(config: any) {
    try {
      const configPath = this._getScheduledExportConfigPath();
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2), 'utf-8');
      logger.info(`[ScheduledExport] 配置已保存: ${configPath}`);
      this._panel.webview.postMessage({
        command: 'showMessage',
        type: 'success',
        text: '计划导出配置已保存'
      });
    } catch (error: any) {
      logger.error(`[ScheduledExport] 保存配置失败: ${error.message}`);
      this._panel.webview.postMessage({
        command: 'showMessage',
        type: 'error',
        text: `保存配置失败: ${error.message}`
      });
    }
  }

  /**
   * 打开计划导出配置 JSON 源文件
   */
  private async _openScheduledExportConfigFile() {
    try {
      const configPath = this._getScheduledExportConfigPath();
      if (!fs.existsSync(configPath)) {
        vscode.window.showWarningMessage('计划导出配置文件不存在，请先点击"保存配置"');
        return;
      }
      const doc = await vscode.workspace.openTextDocument(configPath);
      await vscode.window.showTextDocument(doc, { preview: true });
    } catch (error: any) {
      logger.error(`[ScheduledExport] 打开配置文件失败: ${error.message}`);
      vscode.window.showErrorMessage(`打开配置文件失败: ${error.message}`);
    }
  }

  /**
   * 打开"计划导出任务配置说明"页面（Markdown 转 HTML，独立 webview 页面）
   */
  private async _openScheduledExportHelp(anchor?: string) {
    try {
      const docPath = path.join(this._extensionUri.fsPath, 'docs', 'scheduled-export-guide.md');
      if (!fs.existsSync(docPath)) {
        vscode.window.showWarningMessage('找不到说明文档: ' + docPath);
        return;
      }

      const bodyHtml = this._markdownToHtml(fs.readFileSync(docPath, 'utf-8'));
      const html = this._buildScheduledHelpHtml(bodyHtml, anchor);

      if (ConfigPanel._scheduledHelpPanel) {
        ConfigPanel._scheduledHelpPanel.webview.html = html;
        ConfigPanel._scheduledHelpPanel.reveal(vscode.ViewColumn.Beside);
        return;
      }

      const panel = vscode.window.createWebviewPanel(
        'scheduledExportHelp',
        '计划导出任务配置说明',
        vscode.ViewColumn.Beside,
        { enableScripts: true, retainContextWhenHidden: true }
      );
      panel.webview.html = html;
      panel.onDidDispose(() => {
        ConfigPanel._scheduledHelpPanel = undefined;
      }, null, []);
      ConfigPanel._scheduledHelpPanel = panel;
    } catch (error: any) {
      logger.error(`[ScheduledExport] 打开说明文档失败: ${error.message}`);
      vscode.window.showErrorMessage(`打开说明文档失败: ${error.message}`);
    }
  }

  /**
   * 生成说明文档页面 HTML
   */
  private _buildScheduledHelpHtml(bodyHtml: string, anchor?: string): string {
    const scrollScript = anchor
      ? `<script>window.addEventListener('load',function(){var el=document.getElementById(${JSON.stringify(anchor)});if(el){el.scrollIntoView();}});</script>`
      : '';
    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline';">
<title>计划导出任务配置说明</title>
<style>
  body {
    font-family: var(--vscode-font-family);
    font-size: var(--vscode-font-size);
    color: var(--vscode-foreground);
    background: var(--vscode-editor-background);
    padding: 12px 28px 40px 28px;
    line-height: 1.75;
    max-width: 980px;
  }
  h1 { font-size: 1.6em; border-bottom: 2px solid var(--vscode-panel-border); padding-bottom: 8px; }
  h2 { font-size: 1.25em; margin-top: 28px; border-bottom: 1px solid var(--vscode-panel-border); padding-bottom: 5px; }
  h3 { font-size: 1.05em; margin-top: 20px; color: var(--vscode-textLink-foreground); }
  p { margin: 8px 0; }
  ul, ol { margin: 6px 0; padding-left: 24px; }
  li { margin: 3px 0; }
  code {
    font-family: var(--vscode-editor-font-family);
    background: var(--vscode-textCodeBlock-background);
    padding: 1px 5px;
    border-radius: 3px;
    font-size: 0.95em;
  }
  pre {
    background: var(--vscode-textCodeBlock-background);
    padding: 10px 12px;
    border-radius: 4px;
    overflow-x: auto;
    line-height: 1.5;
  }
  pre code { background: transparent; padding: 0; }
  table { border-collapse: collapse; margin: 10px 0; }
  th, td { border: 1px solid var(--vscode-panel-border); padding: 4px 10px; text-align: left; }
  th { background: var(--vscode-textCodeBlock-background); }
  a { color: var(--vscode-textLink-foreground); }
</style>
</head>
<body>
${bodyHtml}
${scrollScript}
</body>
</html>`;
  }

  /**
   * 极简 Markdown → HTML（支持标题、代码块、列表、表格、段落与常用行内格式）
   */
  private _markdownToHtml(md: string): string {
    const lines = md.replace(/\r\n/g, '\n').split('\n');
    const out: string[] = [];
    let i = 0;

    const escapeHtml = (s: string) => s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');

    const inline = (s: string) => {
      let t = escapeHtml(s);
      t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
      t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
      t = t.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');
      return t;
    };

    const isListLine = (s: string) => /^\s*[-*]\s+/.test(s);
    const isOrderedLine = (s: string) => /^\s*\d+\.\s+/.test(s);
    const isTableLine = (s: string) => /^\s*\|.*\|\s*$/.test(s);

    while (i < lines.length) {
      const line = lines[i];

      if (/^```/.test(line.trim())) {
        i++;
        const code: string[] = [];
        while (i < lines.length && !/^```/.test(lines[i].trim())) {
          code.push(lines[i]);
          i++;
        }
        i++;
        out.push(`<pre><code>${escapeHtml(code.join('\n'))}</code></pre>`);
        continue;
      }

      const heading = line.match(/^(#{1,6})\s+(.*)$/);
      if (heading) {
        const level = heading[1].length;
        let text = heading[2].trim();
        let id = '';
        const idMatch = text.match(/\s*\{#([\w-]+)\}\s*$/);
        if (idMatch) {
          id = idMatch[1];
          text = text.slice(0, idMatch.index).trim();
        }
        out.push(`<h${level}${id ? ` id="${id}"` : ''}>${inline(text)}</h${level}>`);
        i++;
        continue;
      }

      if (isTableLine(line)) {
        const rows: string[] = [];
        while (i < lines.length && isTableLine(lines[i])) {
          rows.push(lines[i]);
          i++;
        }
        const cells = (r: string) => r.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
        const header = cells(rows[0]);
        const bodyRows = rows.slice(2).map(cells);
        const thead = `<thead><tr>${header.map((h) => `<th>${inline(h)}</th>`).join('')}</tr></thead>`;
        const tbody = `<tbody>${bodyRows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody>`;
        out.push(`<table>${thead}${tbody}</table>`);
        continue;
      }

      if (isListLine(line)) {
        const items: string[] = [];
        while (i < lines.length && isListLine(lines[i])) {
          items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
          i++;
        }
        out.push(`<ul>${items.map((it) => `<li>${inline(it)}</li>`).join('')}</ul>`);
        continue;
      }

      if (isOrderedLine(line)) {
        const items: string[] = [];
        while (i < lines.length && isOrderedLine(lines[i])) {
          items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
          i++;
        }
        out.push(`<ol>${items.map((it) => `<li>${inline(it)}</li>`).join('')}</ol>`);
        continue;
      }

      if (line.trim() === '') {
        i++;
        continue;
      }

      const para: string[] = [];
      while (
        i < lines.length
        && lines[i].trim() !== ''
        && !/^```/.test(lines[i].trim())
        && !/^#{1,6}\s+/.test(lines[i])
        && !isListLine(lines[i])
        && !isOrderedLine(lines[i])
        && !isTableLine(lines[i])
      ) {
        para.push(lines[i]);
        i++;
      }
      out.push(`<p>${para.map(inline).join('<br>')}</p>`);
    }

    return out.join('\n');
  }

  /**
   * 加载计划导出配置
   */
  private async _loadScheduledExportConfig() {
    try {
      const configPath = this._getScheduledExportConfigPath();
      let config: any = { baseDir: '', tasks: [] };
      
      if (fs.existsSync(configPath)) {
        const content = fs.readFileSync(configPath, 'utf-8');
        config = JSON.parse(content);
      }
      
      this._panel.webview.postMessage({
        command: 'loadScheduledExportConfig',
        config: config
      });
    } catch (error: any) {
      logger.error(`[ScheduledExport] 加载配置失败: ${error.message}`);
    }
  }

  /**
   * 替换目录模板中的变量
   */
  private _resolveExportPath(template: string, envName: string, langcode?: string): string {
    const now = new Date();
    const timestamp = String(now.getTime());
    const y = now.getFullYear();
    const M = String(now.getMonth() + 1).padStart(2, '0');
    const d = String(now.getDate()).padStart(2, '0');
    const h = String(now.getHours()).padStart(2, '0');
    const m = String(now.getMinutes()).padStart(2, '0');
    const s = String(now.getSeconds()).padStart(2, '0');
    const datetimeEN = `${y}${M}${d}_${h}${m}${s}`;
    if (!langcode) {
      const mainConfig = vscode.workspace.getConfiguration('maximoScript');
      langcode = mainConfig.get<string>('langcode', 'EN');
    }

    let resolved = template;
    resolved = resolved.replace(/\$\{envName\}/g, envName || 'default');
    resolved = resolved.replace(/\$\{timestamp\}/g, timestamp);
    resolved = resolved.replace(/\$\{datetimeEN\}/g, datetimeEN);
    resolved = resolved.replace(/\$\{langcode\}/g, langcode);
    
    return resolved;
  }

  /**
   * 向计划导出发送日志
   */
  private _sendScheduledLog(text: string) {
    this._panel.webview.postMessage({
      command: 'updateScheduledExportLog',
      text: text
    });
  }

  /**
   * 更新计划导出进度
   */
  private _updateScheduledProgress(current: number, total: number, statusText: string) {
    this._panel.webview.postMessage({
      command: 'updateScheduledExportProgress',
      current: current,
      total: total,
      statusText: statusText
    });
  }

  /**
   * 更新计划导出单个任务的内部子进度
   */
  private _updateScheduledTaskProgress(taskIndex: number, current: number, total: number, statusText: string) {
    this._panel.webview.postMessage({
      command: 'updateScheduledTaskProgress',
      taskIndex: taskIndex,
      current: current,
      total: total,
      statusText: statusText
    });
  }

  /**
   * 执行计划导出
   */
  private async _executeScheduledExport(planConfig: any) {
    try {
      const tasks = planConfig.tasks || [];
      const baseDir = planConfig.baseDir || '';
      const enabledTasks = tasks.filter((t: any) => t.enabled);
      
      if (enabledTasks.length === 0) {
        this._sendScheduledLog('⚠️ 没有启用的导出任务');
        return;
      }

      const mainConfig = vscode.workspace.getConfiguration('maximoScript');
      const envName = mainConfig.get<string>('envnum', '');

      const resolvedBaseDir = this._resolveExportPath(baseDir, envName);
      
      this._sendScheduledLog(`📋 计划导出开始，共 ${enabledTasks.length} 个任务`);
      this._sendScheduledLog(`📁 基础目录: ${resolvedBaseDir}`);
      
      this._updateScheduledProgress(0, enabledTasks.length, '');

      if (!fs.existsSync(resolvedBaseDir)) {
        fs.mkdirSync(resolvedBaseDir, { recursive: true });
      }

      let successCount = 0;
      let failCount = 0;

      for (let i = 0; i < enabledTasks.length; i++) {
        const task = enabledTasks[i];
        const taskNum = i + 1;
        
        this._sendScheduledLog(`\n📦 [${taskNum}/${enabledTasks.length}] 开始执行: ${this._getExportFunctionLabel(task.exportFunction)}`);
        
        const taskDir = path.join(resolvedBaseDir, this._resolveExportPath(task.directory, envName, task.language || 'EN'));
        
        if (!fs.existsSync(taskDir)) {
          fs.mkdirSync(taskDir, { recursive: true });
        }

        try {
          await this._executeSingleExportTask(task, taskDir, taskNum, enabledTasks.length, i);
          this._sendScheduledLog(`  ✅ [${taskNum}/${enabledTasks.length}] 完成: ${this._getExportFunctionLabel(task.exportFunction)}`);
          // 如果任务启用了压缩，打包当前任务目录
          if (task.compress) {
            this._sendScheduledLog(`  📦 正在打包任务目录为ZIP...`);
            await this._zipExportDirectory(taskDir);
          }
          successCount++;
        } catch (error: any) {
          this._sendScheduledLog(`  ❌ [${taskNum}/${enabledTasks.length}] 失败: ${this._getExportFunctionLabel(task.exportFunction)} - ${error.message}`);
          logger.error(`[ScheduledExport] 任务 ${taskNum} 失败: ${error.message}`);
          failCount++;
        }

        this._updateScheduledProgress(i + 1, enabledTasks.length, `已完成 ${i + 1}/${enabledTasks.length} 个任务`);
      }

      this._sendScheduledLog(`\n🎉 计划导出完成！成功: ${successCount}, 失败: ${failCount}`);
      this._sendScheduledLog(`📁 保存位置: ${resolvedBaseDir}`);
      
    } catch (error: any) {
      this._sendScheduledLog(`❌ 计划导出过程出错: ${error.message}`);
      logger.error(`[ScheduledExport] 执行失败: ${error.message}`);
    } finally {
      this._panel.webview.postMessage({ command: 'scheduledExportComplete' });
    }
  }

  /**
   * 获取导出功能显示标签
   */
  private _getExportFunctionLabel(func: string): string {
    const labels: Record<string, string> = {
      'extractMaxobject': '导出 MAXOBJECT',
      'extractMessage': '导出消息',
      'extractDomain': '导出域',
      'extractCondition': '导出条件表达式',
      'extractIntObject': '导出对象结构',
      'extractScript': '导出脚本',
      'extractAppXml': '导出应用XML'
    };
    return labels[func] || func;
  }

  /**
   * 执行本地过滤脚本，对接口返回的清单做过滤/调整
   * 脚本约定：module.exports = function (list, ctx) { return 新数组 }
   * - 支持在脚本内 require 其他本地脚本（相对脚本所在目录解析，可用 ./ 或 ../）
   * - 返回值必须是数组，否则视为脚本错误
   */
  private _runLocalFilterScript(
    list: any[],
    scriptPath: string | undefined,
    ctx: { type: string; language?: string; taskIndex: number },
    label: string,
    logFn?: (msg: string) => void
  ): any[] {
    const raw = (scriptPath || '').trim();
    if (!raw) {
      return list;
    }

    let resolved = raw;
    if (!path.isAbsolute(resolved)) {
      const workspaceFolders = vscode.workspace.workspaceFolders;
      const baseDir = workspaceFolders && workspaceFolders.length > 0 ? workspaceFolders[0].uri.fsPath : process.cwd();
      resolved = path.resolve(baseDir, raw);
    }

    if (!fs.existsSync(resolved)) {
      throw new Error(`过滤脚本不存在: ${resolved}`);
    }

    const scriptDir = path.dirname(resolved);

    // 清掉脚本及其所在目录下依赖的 require 缓存，保证修改脚本后无需重启插件
    for (const key of Object.keys(require.cache)) {
      if (key.startsWith(scriptDir)) {
        delete require.cache[key];
      }
    }

    const code = fs.readFileSync(resolved, 'utf-8');
    const localRequire = createRequire(resolved);
    const moduleObj: any = { exports: {} };
    const scriptCtx = {
      ...ctx,
      scriptPath: resolved,
      log: (msg: string) => {
        const text = `    🧩 [${label}] ${msg}`;
        if (logFn) {
          logFn(text);
        } else {
          this._sendScheduledLog(text);
        }
      }
    };

    try {
      const runner = new Function('module', 'exports', 'require', '__filename', '__dirname', code);
      runner(moduleObj, moduleObj.exports, localRequire, resolved, scriptDir);
    } catch (error: any) {
      throw new Error(`过滤脚本执行失败(${path.basename(resolved)}): ${error.message}`);
    }

    let filterFn: any = moduleObj.exports;
    if (filterFn && typeof filterFn.default === 'function') {
      filterFn = filterFn.default;
    }
    if (typeof filterFn !== 'function') {
      throw new Error(`过滤脚本未导出函数，请使用 module.exports = function(list, ctx) {...}: ${resolved}`);
    }

    let result: any;
    try {
      result = filterFn(list, scriptCtx);
    } catch (error: any) {
      throw new Error(`过滤脚本运行出错(${path.basename(resolved)}): ${error.message}`);
    }

    if (!Array.isArray(result)) {
      throw new Error(`过滤脚本返回值不是数组: ${resolved}`);
    }

    const summary = `    🧩 过滤脚本 ${path.basename(resolved)}: ${list.length} → ${result.length}`;
    if (logFn) {
      logFn(summary);
    } else {
      this._sendScheduledLog(summary);
    }
    return result;
  }

  /**
   * 获取 MAXOBJECT 名称清单（导出与过滤脚本测试共用）
   */
  private async _fetchMaxobjectNames(language: string): Promise<any[]> {
    const maxobjectResult = await httpRequestToMaximo({
      url: `script/SKS_GET_MAXOBJECTNAMES?_langcode=${language}`,
      method: 'GET'
    });

    if (maxobjectResult.status !== 200 || !maxobjectResult.data) {
      throw new Error(`获取 MAXOBJECT 列表失败: HTTP ${maxobjectResult.status}`);
    }

    if (Array.isArray(maxobjectResult.data)) {
      return maxobjectResult.data;
    }
    if (maxobjectResult.data.member && Array.isArray(maxobjectResult.data.member)) {
      return maxobjectResult.data.member;
    }
    throw new Error('MAXOBJECT 列表格式不正确');
  }

  /**
   * 获取脚本名称清单（导出与过滤脚本测试共用）
   */
  private async _fetchAutoscriptNames(language: string): Promise<string[]> {
    const scriptsResult = await httpRequestToMaximo({
      url: `script/SKS_GET_AUTOSCRIPTNAMES?_langcode=${language}`,
      method: 'GET'
    });

    if (scriptsResult.status !== 200 || !scriptsResult.data) {
      throw new Error(`获取脚本列表失败: HTTP ${scriptsResult.status}`);
    }

    let list: any[];
    if (Array.isArray(scriptsResult.data)) {
      list = scriptsResult.data;
    } else if (scriptsResult.data.member && Array.isArray(scriptsResult.data.member)) {
      list = scriptsResult.data.member;
    } else {
      throw new Error('脚本列表格式不正确');
    }

    // 与工具箱 _extractScripts 保持一致的字段提取方式，统一为脚本名数组
    return list
      .map((info) => (typeof info === 'string'
        ? info
        : (info.autoScript || info['oslc:autoscript'] || info.autoscript || info.AUTOSCRIPT || '')))
      .filter((name) => !!name);
  }

  /**
   * 获取对象结构导出响应数据（导出与过滤脚本测试共用）
   */
  private async _fetchIntObjectsResponse(language: string, where: string, ignoreDefVal: boolean): Promise<any> {
    const whereClause = (where || '1=1').trim();
    const exportUrl = `script/SKS.AUTOSCRIPT.OBJECTS?_langcode=${language}&ignoreDefVal=${ignoreDefVal}&_type=integrationobjects&_action=export`;
    const exportResult = await httpRequestToMaximo({
      url: exportUrl,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: { where: whereClause }
    });

    if (exportResult.status !== 200 || !exportResult.data) {
      throw new Error(`导出对象结构失败: HTTP ${exportResult.status}`);
    }

    let responseData = exportResult.data;
    if (typeof responseData === 'string') {
      try { responseData = JSON.parse(responseData); } catch (e) { }
    }

    if (responseData.status === 'error') {
      throw new Error(`导出对象结构失败: ${responseData.message || '未知错误'}`);
    }

    return responseData;
  }

  /**
   * 获取应用名称清单（导出与过滤脚本测试共用）
   */
  private async _fetchAppScreenNames(language: string, ignoreMetadata: boolean): Promise<string[]> {
    const screensUrl = `script/SKS.AUTOSCRIPT.SCREENS?_langcode=${language}${ignoreMetadata ? '&ignoreMetadata=true' : ''}`;
    const screensResult = await httpRequestToMaximo({
      url: screensUrl,
      method: 'GET'
    });

    if (screensResult.status !== 200 || !screensResult.data) {
      throw new Error(`获取应用列表失败: HTTP ${screensResult.status}`);
    }

    if (Array.isArray(screensResult.data.screenNames)) {
      return screensResult.data.screenNames;
    }
    throw new Error('应用列表格式不正确');
  }

  /**
   * 测试过滤脚本：按任务参数拉取清单（不写文件）→ 执行本地过滤脚本 → 回传前后结果
   */
  private async _testScheduledFilterScript(task: any, taskIndex: number) {
    const exportFunction = task?.exportFunction || '';
    const language = task?.language || 'EN';
    const filterScript = task?.filterScript || '';
    const labels: Record<string, string> = {
      extractAppXml: '应用XML',
      extractMaxobject: 'MAXOBJECT',
      extractIntObject: '对象结构',
      extractScript: '脚本'
    };
    const label = labels[exportFunction];

    if (!label) {
      this._panel.webview.postMessage({
        command: 'scheduledFilterTestResult',
        taskIndex,
        ok: false,
        error: `该任务类型不支持过滤脚本测试: ${exportFunction || '(未选择功能)'}`
      });
      return;
    }

    this._panel.webview.postMessage({ command: 'scheduledFilterTestStart', taskIndex });
    const startedAt = Date.now();
    const logs: string[] = [];

    try {
      let list: any[];
      if (exportFunction === 'extractAppXml') {
        list = await this._fetchAppScreenNames(language, task?.ignoreMetadata === true);
      } else if (exportFunction === 'extractMaxobject') {
        list = await this._fetchMaxobjectNames(language);
      } else if (exportFunction === 'extractScript') {
        list = await this._fetchAutoscriptNames(language);
      } else {
        const responseData = await this._fetchIntObjectsResponse(language, task?.where || '1=1', task?.ignoreDefVal === true);
        list = responseData.integrationobjects || [];
      }

      const total = list.length;
      const filtered = this._runLocalFilterScript(
        list,
        filterScript,
        { type: exportFunction, language, taskIndex },
        label,
        (msg) => logs.push(msg)
      );

      const nameOf = (item: any): string => {
        if (item === null || item === undefined) {
          return String(item);
        }
        if (typeof item === 'string') {
          return item;
        }
        if (typeof item !== 'object') {
          return String(item);
        }
        const name = item.objectName || item.OBJECTNAME || item.intObjectName || item.INTOBJECTNAME
          || item.name || item.NAME || item.description || item.DESCRIPTION;
        return name ? String(name) : JSON.stringify(item).slice(0, 200);
      };

      const keptNames = new Set(filtered.map(nameOf));
      const removedNames = list.map(nameOf).filter((name) => !keptNames.has(name));

      this._panel.webview.postMessage({
        command: 'scheduledFilterTestResult',
        taskIndex,
        ok: true,
        hasFilterScript: !!filterScript.trim(),
        total,
        kept: filtered.length,
        removed: Math.max(0, total - filtered.length),
        keptSample: filtered.slice(0, 200).map(nameOf),
        removedSample: removedNames.slice(0, 200),
        removedListed: removedNames.length,
        logs: logs.slice(-100),
        elapsedMs: Date.now() - startedAt
      });
    } catch (error: any) {
      this._panel.webview.postMessage({
        command: 'scheduledFilterTestResult',
        taskIndex,
        ok: false,
        error: error.message || String(error),
        logs: logs.slice(-100),
        elapsedMs: Date.now() - startedAt
      });
    }
  }

  /**
   * 执行单个导出任务
   */
  private async _executeSingleExportTask(task: any, taskDir: string, taskNum: number, totalTasks: number, taskIndex: number): Promise<void> {
    const exportFunction = task.exportFunction;
    
    switch (exportFunction) {
      case 'extractMaxobject':
        this._sendScheduledLog(`  🔄 正在导出 MAXOBJECT 到 ${taskDir}，线程数: ${task.threadCount || 5}`);
        await this._extractMaxobjectForScheduled(taskDir, task.language || 'EN', task.ignoreDefVal || false, task.threadCount || 5, task.compress || false, taskIndex, task.filterScript || '');
        break;
      case 'extractMessage':
        this._sendScheduledLog(`  🔄 正在导出消息到 ${taskDir}，线程数: ${task.threadCount || 5}`);
        await this._extractMessagesForScheduled(taskDir, task.language || 'EN', task.ignoreDefVal || false, task.threadCount || 5, task.compress || false, task.pageSize || 5000, taskIndex);
        break;
      case 'extractDomain':
        this._sendScheduledLog(`  🔄 正在导出域到 ${taskDir}`);
        await this._extractDomainsForScheduled(taskDir, task.language || 'EN', task.ignoreDefVal || false, taskIndex);
        break;
      case 'extractCondition':
        this._sendScheduledLog(`  🔄 正在导出条件表达式到 ${taskDir}`);
        await this._extractConditionsForScheduled(taskDir, task.language || 'EN', task.where || '1=1', taskIndex);
        break;
      case 'extractIntObject':
        this._sendScheduledLog(`  🔄 正在导出对象结构到 ${taskDir}`);
        await this._extractIntObjectsForScheduled(taskDir, task.language || 'EN', task.where || '1=1', task.ignoreDefVal || false, taskIndex, task.filterScript || '');
        break;
      case 'extractScript':
        this._sendScheduledLog(`  🔄 正在导出脚本到 ${taskDir}，线程数: ${task.threadCount || 5}`);
        await this._extractScriptsForScheduled(taskDir, task.threadCount || 5, task.compress || false, taskIndex, task.language || 'EN', task.filterScript || '');
        break;
      case 'extractAppXml':
        this._sendScheduledLog(`  🔄 正在导出应用XML到 ${taskDir}，线程数: ${task.threadCount || 5}${task.exportMafZip ? '，含 MAFAPPDATA zip' : ''}`);
        await this._extractAppXmlForScheduled(taskDir, task.threadCount || 5, task.compress || false, taskIndex, task.language || 'EN', task.ignoreMetadata || false, task.exportMafZip || false, task.filterScript || '');
        break;
      default:
        throw new Error(`未知的导出功能: ${exportFunction}`);
    }
  }

  /**
   * 计划导出中的 MAXOBJECT 导出
   */
  private async _extractMaxobjectForScheduled(taskDir: string, language: string, ignoreDefVal: boolean, threadCount: number, compress: boolean, taskIndex: number, filterScript: string = ''): Promise<void> {
    let allObjects = await this._fetchMaxobjectNames(language);

    allObjects = this._runLocalFilterScript(allObjects, filterScript, { type: 'extractMaxobject', language, taskIndex }, 'MAXOBJECT');

    if (allObjects.length === 0) {
      throw new Error('没有需要导出的 MAXOBJECT');
    }

    this._sendScheduledLog(`  📋 共 ${allObjects.length} 个 MAXOBJECT`);

    let successCount = 0;
    let failCount = 0;
    let currentIndex = 0;
    let completedCount = 0;
    const total = allObjects.length;

    const exportSingle = async (): Promise<boolean> => {
      const index = currentIndex++;
      if (index >= total) return false;
      const obj = allObjects[index];
      const objectName = obj.objectName || obj.OBJECTNAME || '';

      try {
        const exportUrl = `script/SKS_EXPORT_DBCONFIG?_langcode=${language}`;
        const exportResult = await httpRequestToMaximo({
          url: exportUrl,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          data: { objectNames: [objectName], ...(ignoreDefVal ? { ignoreDefVal: true } : {}) }
        });

        if (exportResult.status !== 200 || !exportResult.data) {
          this._sendScheduledLog(`    ❌ 导出失败: ${objectName} - HTTP ${exportResult.status}`);
          return false;
        }

        let responseData = exportResult.data;
        if (typeof responseData === 'string') {
          try { responseData = JSON.parse(responseData); } catch (e) { }
        }

        const fileName = `DBCONFIG_${objectName}.json`;
        const filePath = path.join(taskDir, fileName);
        fs.writeFileSync(filePath, JSON.stringify(responseData, null, 2), 'utf-8');
        
        this._sendScheduledLog(`    ✅ 已保存: ${fileName}`);
        completedCount++;
        this._updateScheduledTaskProgress(taskIndex, completedCount, total, `${objectName}`);
        return true;

      } catch (error: any) {
        this._sendScheduledLog(`    ❌ 导出异常: ${objectName} - ${error.message}`);
        completedCount++;
        this._updateScheduledTaskProgress(taskIndex, completedCount, total, `${objectName}`);
        return false;
      }
    };

    const workers = Array.from({ length: Math.min(threadCount, total) }, async () => {
      while (true) {
        const result = await exportSingle();
        if (result === false) break;
      }
    });

    await Promise.all(workers);
  }

  /**
   * 计划导出中的消息导出
   */
  private async _extractMessagesForScheduled(taskDir: string, language: string, ignoreDefVal: boolean, threadCount: number, compress: boolean, pageSize: number, taskIndex: number): Promise<void> {
    
    // 获取总数
    const countUrl = `script/SKS_EXPORT_MESSAGES?_langcode=${language}&ignoreDefVal=${ignoreDefVal}&apiType=exp&pageNum=1&pageSize=1`;
    const countResult = await httpRequestToMaximo({
      url: countUrl,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: { filterMode: 'where', where: '1=1' }
    });

    if (countResult.status !== 200 || !countResult.data) {
      throw new Error(`获取消息总数失败: HTTP ${countResult.status}`);
    }

    let countData = countResult.data;
    if (typeof countData === 'string') {
      try { countData = JSON.parse(countData); } catch (e) { }
    }

    if (countData.status === 'error') {
      throw new Error(`获取消息总数失败: ${countData.message || '未知错误'}`);
    }

    const totalRecords = countData.total || 0;
    if (totalRecords === 0) {
      throw new Error('没有需要导出的消息记录');
    }

    const totalPages = Math.ceil(totalRecords / pageSize);
    this._sendScheduledLog(`  📋 共 ${totalRecords} 条消息，分 ${totalPages} 页`);

    const maxConcurrent = Math.min(threadCount, totalPages);
    const pageList = Array.from({ length: totalPages }, (_, i) => i + 1);
    let currentIndex = 0;
    let completedCount = 0;

    const exportSinglePage = async (): Promise<boolean> => {
      const pageNum = currentIndex++;
      if (pageNum >= totalPages) return false;
      const page = pageList[pageNum];

      try {
        const exportUrl = `script/SKS_EXPORT_MESSAGES?_langcode=${language}&ignoreDefVal=${ignoreDefVal}&pageNum=${page}&pageSize=${pageSize}`;
        const exportResult = await httpRequestToMaximo({
          url: exportUrl,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          data: { filterMode: 'where', where: '1=1' }
        });

        if (exportResult.status !== 200 || !exportResult.data) {
          completedCount++;
          this._updateScheduledTaskProgress(taskIndex, completedCount, totalPages, `第 ${page} 页`);
          return false;
        }

        let responseData = exportResult.data;
        if (typeof responseData === 'string') {
          try { responseData = JSON.parse(responseData); } catch (e) { }
        }

        if (responseData.status === 'error') {
          completedCount++;
          this._updateScheduledTaskProgress(taskIndex, completedCount, totalPages, `第 ${page} 页`);
          return false;
        }

        const fileName = `messages_page_${page}.json`;
        const filePath = path.join(taskDir, fileName);
        fs.writeFileSync(filePath, JSON.stringify(responseData, null, 2), 'utf-8');
        completedCount++;
        this._updateScheduledTaskProgress(taskIndex, completedCount, totalPages, `第 ${page} 页`);
        return true;

      } catch (error: any) {
        completedCount++;
        this._updateScheduledTaskProgress(taskIndex, completedCount, totalPages, `第 ${page} 页`);
        return false;
      }
    };

    const workers = Array.from({ length: maxConcurrent }, async () => {
      while (true) {
        const result = await exportSinglePage();
        if (result === false) break;
      }
    });

    await Promise.all(workers);
    this._sendScheduledLog(`  ✅ 消息导出完成，共 ${totalPages} 页`);
  }

  /**
   * 计划导出中的域导出（通过 SKS.AUTOSCRIPT.OBJECTS?_type=domains 接口，一次性导出全部，单个文件）
   */
  private async _extractDomainsForScheduled(taskDir: string, language: string, ignoreDefVal: boolean, taskIndex: number): Promise<void> {
    this._sendScheduledLog('  🏷️ 正在导出域定义（一次性导出全部）...');

    const exportUrl = `script/SKS.AUTOSCRIPT.OBJECTS?_langcode=${language}&_action=export&_type=domains&apiType=exp&ignoreDefVal=${ignoreDefVal}`;
    const exportResult = await httpRequestToMaximo({
      url: exportUrl,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: { where: '1=1' },
      timeout: EXPORT_REQUEST_TIMEOUT_MS
    });

    if (exportResult.status !== 200 || !exportResult.data) {
      throw new Error(`导出域定义失败: HTTP ${exportResult.status}`);
    }

    let responseData = exportResult.data;
    if (typeof responseData === 'string') {
      try { responseData = JSON.parse(responseData); } catch (e) { }
    }

    if (responseData.status === 'error') {
      throw new Error(`导出域定义失败: ${responseData.message || '未知错误'}`);
    }

    const domains = responseData.domains || [];
    if (domains.length === 0) {
      throw new Error('没有需要导出的域定义记录');
    }

    const fileName = 'domains.json';
    const filePath = path.join(taskDir, fileName);
    fs.writeFileSync(filePath, JSON.stringify(responseData, null, 2), 'utf-8');

    this._sendScheduledLog(`    ✅ 已保存: ${fileName}（${domains.length} 条）`);
    this._updateScheduledTaskProgress(taskIndex, 1, 1, 'domains.json');
  }

  /**
   * 计划导出中的条件表达式导出
   */
  private async _extractConditionsForScheduled(taskDir: string, language: string, where: string, taskIndex: number): Promise<void> {
    const config = vscode.workspace.getConfiguration('maximoScript');
    const serverUrl = config.get<string>('serverUrl', '');

    if (!serverUrl) {
      throw new Error('请先在设置中配置服务器地址');
    }

    if (!ConfigPanel.checkConfig()) {
      throw new Error('配置不完整，请先在配置面板中设置服务器信息');
    }

    const whereClause = (where || '1=1').trim();
    this._sendScheduledLog(`  🔍 where: ${whereClause}`);

    const exportUrl = `script/SKS_CONDITION_MANAGE?_action=export&_langcode=${language}&ignoreDefVal=false`;
    const exportResult = await httpRequestToMaximo({
      url: exportUrl,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      data: { where: whereClause }
    });

    if (exportResult.status !== 200 || !exportResult.data) {
      throw new Error(`导出条件表达式失败: HTTP ${exportResult.status}`);
    }

    let responseData = exportResult.data;
    if (typeof responseData === 'string') {
      try { responseData = JSON.parse(responseData); } catch (e) { }
    }

    if (responseData.status === 'error') {
      throw new Error(`导出条件表达式失败: ${responseData.message || '未知错误'}`);
    }

    const conditions = responseData.conditions || [];
    if (conditions.length === 0) {
      throw new Error('没有符合 where 条件的条件表达式记录');
    }

    const fileName = 'conditions.json';
    const filePath = path.join(taskDir, fileName);
    fs.writeFileSync(filePath, JSON.stringify(responseData, null, 2), 'utf-8');

    this._sendScheduledLog(`    ✅ 已保存: ${fileName}（${conditions.length} 条）`);
    this._updateScheduledTaskProgress(taskIndex, 1, 1, 'conditions.json');
  }

  /**
   * 计划导出中的对象结构导出
   */
  private async _extractIntObjectsForScheduled(taskDir: string, language: string, where: string, ignoreDefVal: boolean, taskIndex: number, filterScript: string = ''): Promise<void> {
    const config = vscode.workspace.getConfiguration('maximoScript');
    const serverUrl = config.get<string>('serverUrl', '');

    if (!serverUrl) {
      throw new Error('请先在设置中配置服务器地址');
    }

    if (!ConfigPanel.checkConfig()) {
      throw new Error('配置不完整，请先在配置面板中设置服务器信息');
    }

    const whereClause = (where || '1=1').trim();
    this._sendScheduledLog(`  🔍 where: ${whereClause}`);

    const responseData = await this._fetchIntObjectsResponse(language, whereClause, ignoreDefVal);

    let intObjects = responseData.integrationobjects || [];
    if (intObjects.length === 0) {
      throw new Error('没有符合 where 条件的对象结构记录');
    }

    intObjects = this._runLocalFilterScript(intObjects, filterScript, { type: 'extractIntObject', language, taskIndex }, '对象结构');
    responseData.integrationobjects = intObjects;

    const fileName = 'integrationobjects.json';
    const filePath = path.join(taskDir, fileName);
    fs.writeFileSync(filePath, JSON.stringify(responseData, null, 2), 'utf-8');

    this._sendScheduledLog(`    ✅ 已保存: ${fileName}（${intObjects.length} 个）`);
    this._updateScheduledTaskProgress(taskIndex, 1, 1, 'integrationobjects.json');
  }

  /**
   * 计划导出中的脚本导出
   */
  private async _extractScriptsForScheduled(taskDir: string, threadCount: number, compress: boolean, taskIndex: number, language: string, filterScript: string = ''): Promise<void> {
    const config = vscode.workspace.getConfiguration('maximoScript');
    const serverUrl = config.get<string>('serverUrl', '');
    
    if (!serverUrl) {
      throw new Error('请先在设置中配置服务器地址');
    }

    if (!ConfigPanel.checkConfig()) {
      throw new Error('配置不完整，请先在配置面板中设置服务器信息');
    }

    // 获取所有脚本名称
    let scriptNames = await this._fetchAutoscriptNames(language);

    scriptNames = this._runLocalFilterScript(scriptNames, filterScript, { type: 'extractScript', language, taskIndex }, '脚本');

    if (scriptNames.length === 0) {
      throw new Error('没有需要导出的脚本');
    }

    this._sendScheduledLog(`  📋 共 ${scriptNames.length} 个脚本`);

    let successCount = 0;
    let failCount = 0;
    let currentIndex = 0;
    let completedCount = 0;
    const total = scriptNames.length;

    const exportSingleScript = async (): Promise<boolean> => {
      const index = currentIndex++;
      if (index >= total) return false;
      const scriptName = scriptNames[index];
      
      if (!scriptName) {
        logger.warn(`[_extractScriptsForScheduled] 跳过无效脚本 [${index + 1}]`);
        completedCount++;
        this._updateScheduledTaskProgress(taskIndex, completedCount, total, '(无效)');
        return false;
      }

      try {
        // 使用 POST + body 方式获取元数据（与工具箱 _extractScripts 一致）
        const metadataResult = await httpRequestToMaximo({
          url: `script/SKS_GET_AUTOSCRIPTINFOBYNAME?_langcode=${language}`,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          data: { 'AUTOSCRIPT': scriptName }
        });

        if (metadataResult.status !== 200 || !metadataResult.data) {
          failCount++;
          completedCount++;
          this._updateScheduledTaskProgress(taskIndex, completedCount, total, `${scriptName} ❌`);
          return false;
        }

        // 解析返回的JSON数据
        let metadata: any;
        try {
          metadata = typeof metadataResult.data === 'string' ? JSON.parse(metadataResult.data) : metadataResult.data;
        } catch (parseErr: any) {
          failCount++;
          completedCount++;
          this._updateScheduledTaskProgress(taskIndex, completedCount, total, `${scriptName} ❌`);
          return false;
        }

        if (metadata.code !== 200 || !metadata.data) {
          logger.warn(`[_extractScriptsForScheduled] 元数据响应错误: ${scriptName} - ${metadata.message || 'unknown'}`);
          failCount++;
          completedCount++;
          this._updateScheduledTaskProgress(taskIndex, completedCount, total, `${scriptName} ❌`);
          return false;
        }

        const scriptData = metadata.data;

        // 按 ibm_packagepath 创建包目录结构（与工具箱 _extractScripts 一致）
        const packagePathValue = scriptData.ibm_packagepath || scriptData.PACKAGEPATH || scriptData.IBM_PACKAGEPATH;
        let scriptExportDir = taskDir;
        if (packagePathValue && packagePathValue.trim() !== '') {
          const packagePath = packagePathValue.replace(/\./g, path.sep);
          scriptExportDir = path.join(taskDir, packagePath);
          if (!fs.existsSync(scriptExportDir)) {
            fs.mkdirSync(scriptExportDir, { recursive: true });
          }
        }

        // 保存配置文件（JSON格式）
        const jsonFileName = `${scriptName}.json`;
        const jsonFilePath = path.join(scriptExportDir, jsonFileName);
        fs.writeFileSync(jsonFilePath, JSON.stringify(scriptData, null, 2), 'utf-8');

        // 获取源代码（使用 POST + body 方式，与工具箱一致）
        const exportResult = await httpRequestToMaximo({
          url: `script/SKS_EXP_AUTOSCRIPTBYNAME?_langcode=${language}`,
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          data: { 'AUTOSCRIPT': scriptName }
        });

        if (exportResult.status === 200 && exportResult.data) {
          const sourceCode = typeof exportResult.data === 'string' ? exportResult.data : JSON.stringify(exportResult.data);
          const scriptLanguage = (scriptData.SCRIPTLANGUAGE || scriptData.scriptlanguage || 'javascript').toLowerCase();
          const extMap: Record<string, string> = {
            'javascript': 'js', 'js': 'js', 'python': 'py', 'jython': 'py', 'py': 'py',
            'nashorn': 'js', 'ecmascript': 'js', 'JavaScript': 'js', 'JS': 'js', 'ECMAScript': 'js', 'MBR': 'py'
          };
          const ext = extMap[scriptLanguage] || 'js';
          const codeFileName = `${scriptName}.${ext}`;
          const codeFilePath = path.join(scriptExportDir, codeFileName);
          fs.writeFileSync(codeFilePath, sourceCode, 'utf-8');
          successCount++;
        } else {
          failCount++;
        }

        completedCount++;
        this._updateScheduledTaskProgress(taskIndex, completedCount, total, `${scriptName}`);
        return true;

      } catch (error: any) {
        failCount++;
        completedCount++;
        this._updateScheduledTaskProgress(taskIndex, completedCount, total, `${scriptName} ❌`);
        return false;
      }
    };

    const workers = Array.from({ length: Math.min(threadCount, total) }, async () => {
      while (true) {
        const result = await exportSingleScript();
        if (result === false) break;
      }
    });

    await Promise.all(workers);
    this._sendScheduledLog(`  ✅ 脚本导出完成，成功: ${successCount}, 失败: ${failCount}`);
  }

  /**
   * 计划导出中的应用 XML 导出
   */
  private async _extractAppXmlForScheduled(taskDir: string, threadCount: number, compress: boolean, taskIndex: number, language: string, ignoreMetadata: boolean = false, exportMafZip: boolean = false, filterScript: string = ''): Promise<void> {
    const config = vscode.workspace.getConfiguration('maximoScript');
    const serverUrl = config.get<string>('serverUrl', '');
    
    if (!serverUrl) {
      throw new Error('请先在设置中配置服务器地址');
    }

    if (!ConfigPanel.checkConfig()) {
      throw new Error('配置不完整，请先在配置面板中设置服务器信息');
    }

    // 获取所有应用名称
    let screenNames = await this._fetchAppScreenNames(language, ignoreMetadata);

    screenNames = this._runLocalFilterScript(screenNames, filterScript, { type: 'extractAppXml', language, taskIndex }, '应用XML');

    if (screenNames.length === 0) {
      throw new Error('过滤后没有需要导出的应用');
    }

    this._sendScheduledLog(`  📋 共 ${screenNames.length} 个应用`);

    let currentIndex = 0;
    let completedCount = 0;
    let mafZipCount = 0;
    let mafZipFailCount = 0;
    const total = screenNames.length;

    const exportSingleApp = async (): Promise<boolean> => {
      const index = currentIndex++;
      if (index >= total) return false;
      const screenName = screenNames[index];

      try {
        // 步骤1: 导出应用信息 JSON（不请求 PRESENTATION 大字段）
        const appInfoUrl = `script/SKS.AUTOSCRIPT.SCREENS?_action=exportAppInfo&app=${encodeURIComponent(screenName)}&_langcode=${language}`;
        const appInfoResult = await httpRequestToMaximo({
          url: appInfoUrl,
          method: 'GET'
        });

        if (appInfoResult.status !== 200 || !appInfoResult.data) {
          completedCount++;
          this._updateScheduledTaskProgress(taskIndex, completedCount, total, `${screenName}`);
          return false;
        }

        let appInfo: any = appInfoResult.data;
        if (typeof appInfo === 'string') {
          appInfo = JSON.parse(appInfo.replace(/^\uFEFF/, '').trim());
        }
        if (appInfo && appInfo.code !== undefined && appInfo.data) {
          appInfo = appInfo.data;
        }
        if (!appInfo || appInfo.status === 'error') {
          completedCount++;
          this._updateScheduledTaskProgress(taskIndex, completedCount, total, `${screenName}`);
          return false;
        }

        const appName = String(appInfo.app || screenName).toUpperCase();

        // 步骤2: 通过应用 XML 接口获取当前语言的 XML（与工具箱 Pull / curl 方式一致）
        const xmlUrl = `script/SKS.AUTOSCRIPT.SCREENS/${encodeURIComponent(screenName)}?_langcode=${language}${ignoreMetadata ? '&ignoreMetadata=true' : ''}`;
        let presentationXml: any = undefined;
        const xmlResult = await httpRequestToMaximo({
          url: xmlUrl,
          method: 'GET'
        });
        if (xmlResult.status === 200 && xmlResult.data) {
          let xmlData: any = xmlResult.data;
          if (typeof xmlData === 'string') {
            try {
              xmlData = JSON.parse(xmlData.replace(/^\uFEFF/, '').trim());
            } catch (ignored) { }
          }
          if (xmlData && xmlData.code !== undefined && xmlData.data) {
            xmlData = xmlData.data;
          }
          presentationXml = xmlData && xmlData.presentation;
        } else {
          this._sendScheduledLog(`  ⚠️ ${appName}.xml 获取失败: HTTP ${xmlResult.status}`);
        }

        // 兼容旧版服务端：JSON 中若仍返回 PRESENTATION，一并剔除
        if (appInfo.presentation) {
          delete appInfo.presentation.PRESENTATION;
          if (Object.keys(appInfo.presentation).length === 0) {
            delete appInfo.presentation;
          }
        }

        // 保存应用信息 JSON（不含 XML 内容）
        fs.writeFileSync(path.join(taskDir, `${appName}.json`), JSON.stringify(appInfo, null, 2), 'utf-8');

        if (typeof presentationXml === 'string' && presentationXml.trim() !== '') {
          fs.writeFileSync(path.join(taskDir, `${appName}.xml`), presentationXml, 'utf-8');
        }

        // 步骤3: MAFAPPDATA 类型且启用导出 zip 时下载
        if (appInfo.mafappdata && exportMafZip) {
          const zipResult = await this._exportAppMafZip(appName, taskDir, language);
          if (zipResult.ok) {
            mafZipCount++;
          } else if (zipResult.message) {
            mafZipFailCount++;
          }
        }

        completedCount++;
        this._updateScheduledTaskProgress(taskIndex, completedCount, total, `${screenName}`);
        return true;

      } catch (error: any) {
        completedCount++;
        this._updateScheduledTaskProgress(taskIndex, completedCount, total, `${screenName}`);
        return false;
      }
    };

    const workers = Array.from({ length: Math.min(threadCount, total) }, async () => {
      while (true) {
        const result = await exportSingleApp();
        if (result === false) break;
      }
    });

    await Promise.all(workers);
    if (exportMafZip) {
      this._sendScheduledLog(`  🗜️ MAFAPPDATA zip 已导出 ${mafZipCount} 个${mafZipFailCount > 0 ? `，失败 ${mafZipFailCount} 个` : ''}`);
    }
    this._sendScheduledLog(`  ✅ 应用 XML 导出完成`);
  }

  public dispose() {
    ConfigPanel.currentPanel = undefined;
    this._panel.dispose();
    
    while (this._disposables.length) {
      const disposable = this._disposables.pop();
      if (disposable) {
        disposable.dispose();
      }
    }
  }
}
