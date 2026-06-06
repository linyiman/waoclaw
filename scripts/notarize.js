const { notarize } = require('@electron/notarize');
const { spawnSync } = require('child_process');
const path = require('path');

// 加载 .env 文件
require('dotenv').config();

function tryExtractNotarytoolRequestId(message) {
  if (typeof message !== 'string') return '';
  const match = message.match(/"id"\s*:\s*"([^"]+)"/);
  return match?.[1] || '';
}

function printNotarytoolLog(requestId) {
  if (!requestId) return;
  if (!process.env.APPLE_ID || !process.env.APPLE_APP_SPECIFIC_PASSWORD || !process.env.APPLE_TEAM_ID) return;

  const result = spawnSync(
    'xcrun',
    [
      'notarytool',
      'log',
      requestId,
      '--apple-id',
      process.env.APPLE_ID,
      '--password',
      process.env.APPLE_APP_SPECIFIC_PASSWORD,
      '--team-id',
      process.env.APPLE_TEAM_ID,
    ],
    { encoding: 'utf-8' }
  );

  const output = `${result.stdout || ''}${result.stderr || ''}`.trim();
  if (output) {
    console.error('--- notarytool log ---');
    console.error(output);
    console.error('--- end notarytool log ---');
  }
}

exports.default = async function notarizing(context) {
  const { electronPlatformName, appOutDir } = context;

  if (electronPlatformName !== 'darwin') {
    return;
  }

  if (!process.env.APPLE_ID || !process.env.APPLE_APP_SPECIFIC_PASSWORD) {
    console.warn('⚠️  跳过公证: 未设置 APPLE_ID 或 APPLE_APP_SPECIFIC_PASSWORD');
    console.warn('   如需启用公证，请创建 .env 文件并配置 Apple Developer 凭据');
    console.warn('   参考 .env.example 模板');
    return;
  }

  if (!process.env.APPLE_TEAM_ID) {
    console.warn('⚠️  跳过公证: 未设置 APPLE_TEAM_ID');
    console.warn('   公证需要 APPLE_TEAM_ID');
    return;
  }

  const appName = context.packager.appInfo.productFilename;
  const appPath = path.join(appOutDir, `${appName}.app`);

  console.log(`🔐 正在公证 ${appName}...`);
  console.log(`   应用路径: ${appPath}`);
  console.log(`   Apple ID: ${process.env.APPLE_ID}`);
  console.log(`   Team ID: ${process.env.APPLE_TEAM_ID}`);

  try {
    await notarize({
      appPath: appPath,
      appleId: process.env.APPLE_ID,
      appleIdPassword: process.env.APPLE_APP_SPECIFIC_PASSWORD,
      teamId: process.env.APPLE_TEAM_ID,
    });

    console.log('✅ 公证成功！');
    console.log('   应用已签名并通过公证，可以分发给用户');
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('❌ 公证失败:', message);
    const requestId = tryExtractNotarytoolRequestId(message);
    if (requestId) {
      printNotarytoolLog(requestId);
    }
    console.error('   请检查 Apple Developer 凭据并重试');
    console.error('   访问 https://appstoreconnect.apple.com/notarization-history 查看详情');
    throw error;
  }
};
