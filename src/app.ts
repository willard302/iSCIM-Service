import express from 'express';
import cors from 'cors';
import { errorHandler } from './middlewares/error.js';
import { requireChartsApiKey } from './middlewares/apiKey.js';
import { authRateLimit } from './middlewares/rateLimit.js';
import authRoutes from './routes/authRoutes.js';
import chartsRoutes from './routes/chartsRoutes.js';
import contentRoutes from './routes/contentRoutes.js';
import internalRoutes from './routes/internalRoutes.js';
import musicRoutes from './routes/musicRoutes.js';
import userRoutes from './routes/userRoutes.js';

const app = express();
app.use(express.json());
app.use(express.urlencoded({ extended: true, limit: "200kb" }));

// 公開內容與圖表：任何來源皆可讀取
const publicCors = cors({
  origin: "*",
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
});

// 會員與認證（契約 1.4）：只允許 Capacitor App 內打包前端的 origin；App 以 Bearer token 認證，不開放 credentials
const appCors = cors({
  origin: ['capacitor://localhost', 'https://localhost', 'http://localhost'],
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Authorization', 'Content-Type', 'X-Auth-Mode', 'X-Confirmation-Token'],
  maxAge: 86400,
});

// 路由
app.use('/api/content', publicCors, contentRoutes);
app.use('/api/charts', publicCors, requireChartsApiKey, chartsRoutes);
app.use(['/api/health', '/api/auth', '/api/user', '/api/music'], appCors);
app.use(authRateLimit);
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});
app.use('/api/auth', authRoutes);
app.use('/api/user', userRoutes);
app.use('/api/music', musicRoutes);
// 只給前端專案 server 呼叫，不開放瀏覽器跨網域存取
app.use('/api/internal', internalRoutes);

// ⚠️ 注意：錯誤處理 middleware 要放在所有 routes 後面
app.use(errorHandler);

export default app;
