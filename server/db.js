import mysql from 'mysql2/promise';
import dotenv from 'dotenv';
dotenv.config();

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: process.env.DB_PORT ? Number(process.env.DB_PORT) : 3306,
  user: process.env.DB_USER || 'abdur',
  password: process.env.DB_PASSWORD || 'password123',
  database: process.env.DB_NAME || 'curl_tester',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

export async function initDb() {
  const connection = await pool.getConnection();
  try {
    // Users table
    await connection.query(`
      CREATE TABLE IF NOT EXISTS users (
        id INT AUTO_INCREMENT PRIMARY KEY,
        google_id VARCHAR(255) NOT NULL UNIQUE,
        email VARCHAR(255) NOT NULL UNIQUE,
        name VARCHAR(255),
        avatar VARCHAR(500),
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // History table
    await connection.query(`
      CREATE TABLE IF NOT EXISTS request_history (
        id INT AUTO_INCREMENT PRIMARY KEY,
        user_id INT NOT NULL,
        source VARCHAR(50) DEFAULT 'curl',
        method VARCHAR(20) NOT NULL,
        url TEXT NOT NULL,
        curl_command LONGTEXT,
        headers JSON,
        body LONGTEXT,
        status VARCHAR(20),
        time_ms INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_user_created (user_id, created_at DESC),
        CONSTRAINT fk_history_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    // Shared requests table (for public link sharing like ReqBin c-:shareCode)
    await connection.query(`
      CREATE TABLE IF NOT EXISTS shared_requests (
        id INT AUTO_INCREMENT PRIMARY KEY,
        share_code VARCHAR(32) NOT NULL UNIQUE,
        user_id INT NULL,
        source VARCHAR(50) DEFAULT 'curl',
        method VARCHAR(20) NOT NULL,
        url TEXT NOT NULL,
        curl_command LONGTEXT,
        headers JSON,
        body LONGTEXT,
        response_data JSON,
        views INT DEFAULT 0,
        created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
        INDEX idx_share_code (share_code),
        CONSTRAINT fk_share_user FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
    `);

    console.log('Database tables verified/initialized.');
  } finally {
    connection.release();
  }
}

export default pool;
