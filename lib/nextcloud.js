'use strict';
// בדיקת מצב Nextcloud
const http = require('./http');
const config = require('./config');

async function summary() {
  const n = config.get().nextcloud;
  if (!n.url) return { configured: false };
  const baseUrl = n.url.replace(/\/$/, '');
  const st = await http.json(baseUrl + '/status.php', { insecure: !!n.allowSelfSigned, timeout: 6000 });
  if (!st || typeof st !== 'object') throw new Error('הכתובת עונה, אבל זה לא נראה כמו Nextcloud');
  let info = null;
  if (n.user && n.appPassword) {
    try {
      const r = await http.json(baseUrl + '/ocs/v2.php/apps/serverinfo/api/v1/info?format=json', {
        auth: n.user + ':' + n.appPassword,
        headers: { 'OCS-APIRequest': 'true' },
        insecure: !!n.allowSelfSigned,
        timeout: 8000
      });
      const d = r.ocs.data;
      info = {
        freeSpace: d.nextcloud.system.freespace,
        files: d.nextcloud.storage.num_files,
        users: d.nextcloud.storage.num_users,
        activeUsers24h: d.activeUsers ? d.activeUsers.last24hours : null
      };
    } catch (e) {
      info = { error: 'לא ניתן לקרוא נתוני אחסון (צריך משתמש מנהל + סיסמת אפליקציה): ' + e.message };
    }
  }
  return {
    configured: true,
    url: n.url,
    installed: !!st.installed,
    maintenance: !!st.maintenance,
    version: st.versionstring || st.version || '',
    info
  };
}

module.exports = { summary };
