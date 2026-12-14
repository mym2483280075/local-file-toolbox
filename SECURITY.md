# 安全说明

## 报告问题

请通过本仓库的
[私密漏洞报告](https://github.com/mym2483280075/local-file-toolbox/security/advisories/new)
提交安全问题。不要在公开 Issue 中放入真实身份证件、合同、密钥或其他敏感数据。

报告时请尽量说明：

- 受影响的版本；
- 复现步骤；
- 可能造成的影响；
- 不包含个人隐私的最小测试文件。

## 当前安全边界

- 浏览器和 Electron renderer 不加载远程网页或第三方脚本。
- 原生服务只监听 `127.0.0.1`，使用随机端口和随机令牌。
- Windows 原生 CLI 与 Python 子进程运行在无网络 capability 的 AppContainer 中。
- 输入和输出限制在应用管理的目录；输出不会覆盖原文件。
- 内置引擎版本、归档和可执行文件 SHA-256 固定在
  `native-service/engines.json`。
- 未签名版本不启用自动更新，避免从未经发布者验证的来源安装更新。

普通使用问题、功能建议或不涉及隐私的错误截图可以使用 GitHub Issues。
