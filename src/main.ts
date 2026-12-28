import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { ValidationPipe } from '@nestjs/common';
import * as bodyParser from 'body-parser';
import cookieParser from 'cookie-parser';
import { NestExpressApplication } from '@nestjs/platform-express';
import { setupSwagger } from './swagger';

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // Needed in production when running behind a reverse proxy / load balancer.
  // Helps Express/Nest correctly treat requests as HTTPS for secure cookies.
  app.set('trust proxy', 1);
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
    }),
  );
  app.use(
    '/payments/vtugate-webhook',
    bodyParser.raw({ type: 'application/json' }),
  );
  app.use('/payments/webhook', bodyParser.raw({ type: 'application/json' }));

  const allowedExactOrigins = [
    'http://localhost:3122',
    'http://127.0.0.1:3122',
    'https://www.credinet.net',
    'https://credinet.net',
    'https://credinetfrontend.csdevhub.com',
  ];

  app.enableCors({
    origin: (origin, callback) => {
      if (!origin) {
        return callback(null, true);
      }

      const isLanIp =
        /^http:\/\/(192\.168\.\d+\.\d+|10\.\d+\.\d+\.\d+|172\.(1[6-9]|2[0-9]|3[01])\.\d+\.\d+)(:\d+)?$/.test(
          origin,
        );
      const isLocalhost = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(
        origin,
      );

      if (
        allowedExactOrigins.includes(origin) ||
        isLanIp ||
        isLocalhost ||
        origin.endsWith('.credinet.net') ||
        origin.endsWith('.csdevhub.com')
      ) {
        return callback(null, true);
      }

      return callback(null, true);
    },
    credentials: true,
  });

  app.use(cookieParser());

  app.use(bodyParser.json());

  setupSwagger(app);

  await app.listen(process.env.PORT ?? 3135);
}
bootstrap();
