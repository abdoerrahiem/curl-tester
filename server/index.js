import express from 'express';
import cors from 'cors';
import { Agent, request } from 'undici';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import dotenv from 'dotenv';
import pool, { initDb } from './db.js';
import { executeViaCloudflareWorker } from './cf-worker-request.js';
import { executeWarpRequest } from './warp-request.js';

dotenv.config();

const app = express();
const PORT = process.env.PORT || 3035;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '679480905723-2a923njts4dmr3l84kea5uuh6f40q6gr.apps.googleusercontent.com';
const JWT_SECRET = process.env.JWT_SECRET || 'secret_jwt_curl_tester';

const googleClient = new OAuth2Client(GOOGLE_CLIENT_ID);

app.use(cors());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));

// Auth Middleware (optional or required based on endpoint)
const authenticateUser = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: true, message: 'Authentication required' });
  }

  const token = authHeader.split(' ')[1];
  try {
    const decoded = jwt.verify(token, JWT_SECRET);
    req.user = decoded;
    next();
  } catch (err) {
    return res.status(401).json({ error: true, message: 'Invalid or expired token' });
  }
};

const optionalAuth = async (req, res, next) => {
  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.split(' ')[1];
    try {
      req.user = jwt.verify(token, JWT_SECRET);
    } catch (e) {
      // ignore invalid token for optional auth
    }
  }
  next();
};

// Insecure agent option
const insecureAgent = new Agent({
  connect: {
    rejectUnauthorized: false
  }
});

// Health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', name: 'curl-tester-backend', timestamp: Date.now() });
});

// Auth Routes
app.post('/api/auth/google', async (req, res) => {
  const { credential } = req.body;
  if (!credential) {
    return res.status(400).json({ error: true, message: 'Credential is required' });
  }

  try {
    const ticket = await googleClient.verifyIdToken({
      idToken: credential,
      audience: GOOGLE_CLIENT_ID
    });
    const payload = ticket.getPayload();
    const { sub: googleId, email, name, picture: avatar } = payload;

    if (!email) {
      return res.status(400).json({ error: true, message: 'Email not provided by Google' });
    }

    // Upsert user into MySQL
    const [rows] = await pool.query('SELECT * FROM users WHERE google_id = ? OR email = ? LIMIT 1', [googleId, email]);
    let userId;

    if (rows.length > 0) {
      userId = rows[0].id;
      await pool.query(
        'UPDATE users SET name = ?, avatar = ?, google_id = ? WHERE id = ?',
        [name || rows[0].name, avatar || rows[0].avatar, googleId, userId]
      );
    } else {
      const [insertResult] = await pool.query(
        'INSERT INTO users (google_id, email, name, avatar) VALUES (?, ?, ?, ?)',
        [googleId, email, name, avatar]
      );
      userId = insertResult.insertId;
    }

    const token = jwt.sign(
      { id: userId, email, name, avatar },
      JWT_SECRET,
      { expiresIn: '30d' }
    );

    return res.json({
      token,
      user: {
        id: userId,
        email,
        name,
        avatar
      }
    });
  } catch (error) {
    console.error('Google verification error:', error);
    return res.status(401).json({ error: true, message: 'Google authentication failed: ' + error.message });
  }
});

// Verify current session

// Admin only: List all registered users (Khusus abdoerrahiem@gmail.com)
app.get('/api/users', authenticateUser, async (req, res) => {
  if (req.user.email !== 'abdoerrahiem@gmail.com') {
    return res.status(403).json({ error: true, message: 'Forbidden: Admin access only' });
  }

  try {
    const [rows] = await pool.query(`
      SELECT 
        u.id, 
        u.google_id as googleId, 
        u.email, 
        u.name, 
        u.avatar, 
        u.created_at as createdAt, 
        u.updated_at as updatedAt,
        COUNT(h.id) as totalRequests,
        MAX(h.created_at) as lastActive
      FROM users u
      LEFT JOIN request_history h ON u.id = h.user_id
      GROUP BY u.id
      ORDER BY u.id DESC
    `);
    return res.json({ users: rows });
  } catch (err) {
    console.error('Fetch users error:', err);
    return res.status(500).json({ error: true, message: err.message });
  }
});

app.get('/api/auth/me', authenticateUser, async (req, res) => {
  try {
    const [rows] = await pool.query('SELECT id, email, name, avatar, created_at FROM users WHERE id = ? LIMIT 1', [req.user.id]);
    if (rows.length === 0) {
      return res.status(404).json({ error: true, message: 'User not found' });
    }
    return res.json({ user: rows[0] });
  } catch (err) {
    return res.status(500).json({ error: true, message: err.message });
  }
});

// History Routes (User-specific)
app.get('/api/history', authenticateUser, async (req, res) => {
  try {
    const [rows] = await pool.query(
      `SELECT id, source, method, url, curl_command as curlCommand, headers, body, status, time_ms as timeMs, created_at as timestamp 
       FROM request_history 
       WHERE user_id = ? 
       ORDER BY id DESC 
       LIMIT 100`,
      [req.user.id]
    );

    // Format headers if stringified
    const formatted = rows.map((r) => {
      let parsedHeaders = [];
      try {
        if (typeof r.headers === 'string') {
          const obj = JSON.parse(r.headers);
          parsedHeaders = Array.isArray(obj) ? obj : Object.entries(obj).map(([k, v]) => ({ key: k, value: v }));
        } else if (typeof r.headers === 'object' && r.headers !== null) {
          parsedHeaders = Array.isArray(r.headers) ? r.headers : Object.entries(r.headers).map(([k, v]) => ({ key: k, value: v }));
        }
      } catch (e) {
        parsedHeaders = [];
      }
      return {
        ...r,
        id: String(r.id),
        headers: parsedHeaders
      };
    });

    return res.json({ history: formatted });
  } catch (err) {
    console.error('Fetch history error:', err);
    return res.status(500).json({ error: true, message: err.message });
  }
});

app.post('/api/history', authenticateUser, async (req, res) => {
  const { source = 'curl', method = 'GET', url, curlCommand = '', headers = [], body = '', status = '200', timeMs = 0 } = req.body;
  if (!url) {
    return res.status(400).json({ error: true, message: 'URL is required' });
  }

  try {
    const [result] = await pool.query(
      `INSERT INTO request_history (user_id, source, method, url, curl_command, headers, body, status, time_ms) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        req.user.id,
        source,
        method.toUpperCase(),
        url,
        curlCommand,
        JSON.stringify(headers),
        body,
        String(status),
        timeMs
      ]
    );

    return res.json({
      success: true,
      id: String(result.insertId)
    });
  } catch (err) {
    console.error('Save history error:', err);
    return res.status(500).json({ error: true, message: err.message });
  }
});

app.delete('/api/history/:id', authenticateUser, async (req, res) => {
  try {
    await pool.query('DELETE FROM request_history WHERE id = ? AND user_id = ?', [req.params.id, req.user.id]);
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: true, message: err.message });
  }
});

app.delete('/api/history', authenticateUser, async (req, res) => {
  try {
    await pool.query('DELETE FROM request_history WHERE user_id = ?', [req.user.id]);
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ error: true, message: err.message });
  }
});

// ======================= SHARE REQUEST API =======================
// Create public share link (like ReqBin c-:shareCode)
app.post('/api/share', optionalAuth, async (req, res) => {
  const {
    source = 'curl',
    method = 'GET',
    url,
    curlCommand = '',
    headers = {},
    body = null,
    responseData = null
  } = req.body;

  if (!url) {
    return res.status(400).json({ error: true, message: 'URL is required to share' });
  }

  try {
    // Generate unique random alphanumeric code (8 chars, e.g. 'c-zrw49lvo')
    const randomChars = Math.random().toString(36).substring(2, 10);
    const shareCode = `c-${randomChars}`;
    const userId = req.user?.id || null;

    await pool.query(
      `INSERT INTO shared_requests (share_code, user_id, source, method, url, curl_command, headers, body, response_data) 
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        shareCode,
        userId,
        source,
        method.toUpperCase(),
        url,
        curlCommand,
        JSON.stringify(headers || {}),
        body !== null && typeof body === 'object' ? JSON.stringify(body) : (body || null),
        responseData ? JSON.stringify(responseData) : null
      ]
    );

    return res.json({
      success: true,
      shareCode,
      shareUrl: `https://curl.abdurcodes.com/${shareCode}`
    });
  } catch (err) {
    console.error('Create share error:', err);
    return res.status(500).json({ error: true, message: 'Failed to generate share link: ' + err.message });
  }
});

// Get shared request by code
app.get('/api/share/:code', async (req, res) => {
  let code = req.params.code;
  if (!code.startsWith('c-')) {
    code = `c-${code}`;
  }

  try {
    const [rows] = await pool.query(
      `SELECT * FROM shared_requests WHERE share_code = ? LIMIT 1`,
      [code]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: true, message: 'Shared request not found or expired' });
    }

    // Increment views count asynchronously
    pool.query('UPDATE shared_requests SET views = views + 1 WHERE id = ?', [rows[0].id]).catch(() => {});

    const item = rows[0];
    return res.json({
      success: true,
      data: {
        shareCode: item.share_code,
        source: item.source,
        method: item.method,
        url: item.url,
        curlCommand: item.curl_command,
        headers: typeof item.headers === 'string' ? JSON.parse(item.headers) : item.headers,
        body: item.body,
        responseData: typeof item.response_data === 'string' ? JSON.parse(item.response_data) : item.response_data,
        createdAt: item.created_at
      }
    });
  } catch (err) {
    console.error('Get share error:', err);
    return res.status(500).json({ error: true, message: 'Database error: ' + err.message });
  }
});

// Proxy Execution route
app.post(['/api/proxy', '/api/execute'], optionalAuth, async (req, res) => {
  const {
    method = 'GET',
    url,
    headers = {},
    body = null,
    formData = null,
    insecure = false,
    timeout = 30000,
    source = 'curl',
    curlCommand = ''
  } = req.body;

  if (!url) {
    return res.status(400).json({ error: true, message: 'URL is required' });
  }

  // Security check: cegah SSRF ke localhost / private network dari server
  try {
    const parsedUrl = new URL(url);
    const hostname = parsedUrl.hostname.toLowerCase();
    if (
      hostname === 'localhost' ||
      hostname === '127.0.0.1' ||
      hostname === '::1' ||
      hostname.startsWith('10.') ||
      hostname.startsWith('192.168.') ||
      hostname.startsWith('172.16.') ||
      hostname.startsWith('172.31.')
    ) {
      return res.status(403).json({
        error: true,
        message: 'Akses ke IP privat/lokal server diblokir untuk keamanan.'
      });
    }
  } catch (err) {
    return res.status(400).json({ error: true, message: 'Format URL tidak valid' });
  }

  const startTime = performance.now();

  try {
    const cleanHeaders = {};
    for (const [key, value] of Object.entries(headers)) {
      if (key && value !== undefined && value !== null) {
        cleanHeaders[key] = String(value);
      }
    }

    const requestOptions = {
      method: method.toUpperCase(),
      headers: cleanHeaders,
      timeout,
      insecure
    };

    // Handle multipart/form-data with file attachments
    if (!['GET', 'HEAD'].includes(requestOptions.method) && formData && Array.isArray(formData) && formData.length > 0) {
      const boundary = '----WebKitFormBoundary' + Math.random().toString(36).substring(2) + Date.now().toString(36);
      const chunks = [];
      for (const item of formData) {
        if (!item || !item.key) continue;
        if (item.type === 'file' && item.base64) {
          const fileBuf = Buffer.from(item.base64, 'base64');
          const filename = item.fileName || 'file.bin';
          const contentType = item.contentType || 'application/octet-stream';
          const partHeader = `--${boundary}\r\nContent-Disposition: form-data; name="${item.key}"; filename="${filename}"\r\nContent-Type: ${contentType}\r\n\r\n`;
          chunks.push(Buffer.from(partHeader, 'utf-8'));
          chunks.push(fileBuf);
          chunks.push(Buffer.from('\r\n', 'utf-8'));
        } else {
          const partHeader = `--${boundary}\r\nContent-Disposition: form-data; name="${item.key}"\r\n\r\n${item.value !== undefined && item.value !== null ? item.value : ''}\r\n`;
          chunks.push(Buffer.from(partHeader, 'utf-8'));
        }
      }
      chunks.push(Buffer.from(`--${boundary}--\r\n`, 'utf-8'));
      const fullMultipartBuffer = Buffer.concat(chunks);

      for (const k of Object.keys(cleanHeaders)) {
        if (k.toLowerCase() === 'content-type') {
          delete cleanHeaders[k];
        }
      }
      cleanHeaders['Content-Type'] = `multipart/form-data; boundary=${boundary}`;
      requestOptions.body = fullMultipartBuffer.toString('binary');
    } else if (!['GET', 'HEAD'].includes(requestOptions.method) && body !== null && body !== undefined) {
      requestOptions.body = typeof body === 'object' ? JSON.stringify(body) : String(body);
    }

    // Eksekusi request: gunakan Cloudflare Worker, atau fallback ke Cloudflare WARP SOCKS5 jika insecure atau jika Worker mengembalikan error SSL 526
    let response;
    if (insecure) {
      response = await executeWarpRequest(url, requestOptions);
    } else {
      try {
        response = await executeViaCloudflareWorker(url, requestOptions);
        if (response.statusCode === 526) {
          // SSL cert problem pada Worker edge, fallback via WARP SOCKS5 lokal dengan insecure bypass
          response = await executeWarpRequest(url, { ...requestOptions, insecure: true });
        }
      } catch (err) {
        response = await executeWarpRequest(url, requestOptions);
      }
    }
    const endTime = performance.now();
    const rawBody = response.body;

    const responseHeaders = {};
    for (const [key, value] of Object.entries(response.headers)) {
      responseHeaders[key] = Array.isArray(value) ? value.join(', ') : value;
    }

    const timeMs = Math.round(endTime - startTime);

    // If authenticated user, automatically save to database history as well!
    if (req.user && req.user.id) {
      try {
        const headerList = Object.entries(cleanHeaders).map(([key, value]) => ({ key, value }));
        const historyBody = formData && Array.isArray(formData) && formData.length > 0
          ? `[Multipart Form: ${formData.map(f => f.key + (f.type === 'file' ? ` (@${f.fileName || 'file'})` : `=${f.value}`)).join(', ')}]`
          : (requestOptions.body || '');

        await pool.query(
          `INSERT INTO request_history (user_id, source, method, url, curl_command, headers, body, status, time_ms) 
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            req.user.id,
            source,
            requestOptions.method,
            url,
            curlCommand,
            JSON.stringify(headerList),
            historyBody,
            String(response.statusCode),
            timeMs
          ]
        );
      } catch (dbErr) {
        console.error('Auto save history error:', dbErr);
      }
    }

    return res.json({
      status: response.statusCode,
      headers: responseHeaders,
      body: rawBody,
      size: Buffer.byteLength(rawBody, 'utf8'),
      timeMs
    });
  } catch (error) {
    const endTime = performance.now();
    const timeMs = Math.round(endTime - startTime);

    if (req.user && req.user.id) {
      try {
        await pool.query(
          `INSERT INTO request_history (user_id, source, method, url, curl_command, headers, body, status, time_ms) 
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            req.user.id,
            source,
            method.toUpperCase(),
            url,
            curlCommand,
            JSON.stringify([]),
            body || '',
            'ERR',
            timeMs
          ]
        );
      } catch (dbErr) {
        console.error('Auto save error history:', dbErr);
      }
    }

    return res.status(502).json({
      error: true,
      message: error.message || 'Request execution failed',
      timeMs
    });
  }
});

// Initialize database then start server
initDb()
  .then(() => {
    app.listen(PORT, '127.0.0.1', () => {
      console.log(`cURL Tester backend proxy listening on http://127.0.0.1:${PORT}`);
    });
  })
  .catch((err) => {
    console.error('Failed to initialize database:', err);
    process.exit(1);
  });
