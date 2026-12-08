// مسار "المجلد الأساسي" الحقيقي — لما البرنامج يكون exe معبّى (pkg أو Electron)، __dirname بيشاور
// على نسخة افتراضية جوا الملف التنفيذي، مش على مكان الملف الحقيقي عالقرص.
// نفس درس مشروع app-studio: أي مسار مبني على افتراض بيئة التطوير لازم يتأكد بالبيئة المعبّاة كمان.

const fs = require('fs');
const os = require('os');
const path = require('path');

function baseDir() {
  // pkg بيحقن process.pkg وقت التشغيل جوا الـ exe المعبّى
  if (process.pkg) {
    return path.dirname(process.execPath);
  }

  // Electron معبّى (electron-packager): process.versions.electron موجود بس جوّا عملية Electron
  // فعلية — فحص آمن ما بيأثر إطلاقاً على بناء pkg العادي (CLI)، لأنه الشرط بيوقف قبل require('electron').
  try {
    if (process.versions && process.versions.electron) {
      const { app } = require('electron');
      if (app && app.isPackaged) {
        return path.dirname(process.execPath);
      }
    }
  } catch {
    // مش جوّا Electron أصلاً، أو الموديول مش متاح بهالسياق — نكمل عادي
  }

  return __dirname;
}

function sourceDir() {
  // نفس منطق baseDir() تماماً، إلا بحالة Electron المعبّى: الملفات المصدرية (package.json،
  // node_modules، gui/) موجودة بمجلد resources/app جوا مجلد الـexe، مو جنب الـexe مباشرة
  // (baseDir() بترجع جنب الـexe قصداً لملفات البيانات مثل .env وoutput/ عشان البرنامج يضل محمول).
  if (process.pkg) {
    return path.dirname(process.execPath);
  }

  try {
    if (process.versions && process.versions.electron) {
      const { app } = require('electron');
      if (app && app.isPackaged) {
        return path.join(path.dirname(process.execPath), 'resources', 'app');
      }
    }
  } catch {
    // مش جوّا Electron أصلاً، أو الموديول مش متاح بهالسياق — نكمل عادي
  }

  return __dirname;
}

function isPackaged() {
  // true بس لما نكون داخل بناء مُعبّى (pkg أو Electron معبّى) — مو بوضع التطوير
  if (process.pkg) return true;

  try {
    if (process.versions && process.versions.electron) {
      const { app } = require('electron');
      if (app && app.isPackaged) return true;
    }
  } catch {
    // مش جوّا Electron أصلاً، أو الموديول مش متاح بهالسياق
  }

  return false;
}

function sharedKeysPath(customBaseDir) {
  // مسار ملف المفاتيح المشترك خارج أي مجلد بناء — ينكتب مرة وحدة ويضل متاح لكل النسخ
  let dir = customBaseDir || process.env.VS_KEYS_DIR || path.join(os.homedir(), '.halal-video-studio');
  if (dir.endsWith('.env')) {
    dir = path.dirname(dir);
  }
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {}
  return path.join(dir, 'keys.env');
}

module.exports = { baseDir, sourceDir, isPackaged, sharedKeysPath };
