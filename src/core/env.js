// 读取项目根目录的 .env（模板见 .env.example）：用 npm 直接运行时靠它配置端口等参数。
// Docker 方式不读这个文件，变量在 Dockerfile 和 docker-compose.yml 里。
// 文件不存在就跳过；已经存在的环境变量优先，不会被 .env 覆盖。
const fs = require('node:fs');
const path = require('node:path');

function loadDotEnv(file) {
  let text;
  try { text = fs.readFileSync(file || path.join(__dirname, '..', '..', '.env'), 'utf8'); } catch (e) { return; }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.charAt(0) === '#') continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    const q = val.charAt(0);
    if (q === '"' || q === "'") {
      const end = val.indexOf(q, 1);
      val = end > 0 ? val.slice(1, end) : val.slice(1);
    } else {
      val = val.replace(/\s+#.*$/, '');   // 去掉值后面的行内注释
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && process.env[key] === undefined) process.env[key] = val;
  }
}

module.exports = { loadDotEnv };
