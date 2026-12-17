import express from 'express';
import cors from 'cors';
import { errorHandler } from './middlewares/error.js';
import { requireChartsApiKey } from './middlewares/apiKey.js';
import { authRateLimit } from './middlewares/rateLimit.js';
import { securityHeaders } from './middlewares/securityHeaders.js';
import assetRoutes from './routes/assetRoutes.js';
import authRoutes from './routes/authRoutes.js';
import chakraDetectionRoutes from './routes/chakraDetectionRoutes.js';
import chartsRoutes from './routes/chartsRoutes.js';
import contentRoutes from './routes/contentRoutes.js';
import { getActivityContent } from './controllers/contentController.js';
import cosmosRoutes from './routes/cosmosRoutes.js';
import goldListRoutes from './routes/goldListRoutes.js';
import internalRoutes from './routes/internalRoutes.js';
import locationsRoutes from './routes/locationsRoutes.js';
import musicRoutes from './routes/musicRoutes.js';
import numbersRoutes from './routes/numbersRoutes.js';
import pointsRoutes from './routes/pointsRoutes.js';
import storeRoutes from './routes/storeRoutes.js';
import userRoutes from './routes/userRoutes.js';

const app = express();
app.disable('x-powered-by');
app.use(securityHeaders);
// 黃金名單整份以 JSON 送出（最多 1000 位成員），只有此路由放寬上限；已解析的 body 不會再被下一個 parser 處理
app.use('/api/gold-list', express.json({ limit: "1mb" }));
app.use(express.json({ limit: "100kb" }));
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
// 頭像與公開素材（圖片、音樂）
app.use('/api/assets', publicCors, assetRoutes);
const MEMBER_API_PATHS = [
  '/api/health', '/api/auth', '/api/user', '/api/music', '/api/points', '/api/store', '/api/gold-list',
  '/api/chakra-detection', '/api/numbers', '/api/cosmos', '/api/locations', '/api/activities',
];
app.use(MEMBER_API_PATHS, appCors);
app.use(authRateLimit);
app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok' });
});
app.use('/api/auth', authRoutes);
app.use('/api/user', userRoutes);
app.use('/api/music', musicRoutes);
app.use('/api/points', pointsRoutes);
app.use('/api/store', storeRoutes);
app.use('/api/gold-list', goldListRoutes);
app.use('/api/chakra-detection', chakraDetectionRoutes);
app.use('/api/numbers', numbersRoutes);
app.use('/api/cosmos', cosmosRoutes);
app.use('/api/locations', locationsRoutes);
app.get('/api/activities', getActivityContent);
// 只給前端專案 server 呼叫，不開放瀏覽器跨網域存取
app.use('/api/internal', internalRoutes);

// ⚠️ 注意：錯誤處理 middleware 要放在所有 routes 後面
app.use(errorHandler);

export default app;
