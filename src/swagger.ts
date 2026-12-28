import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

export function setupSwagger(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('CrediNet API')
    .setDescription(
      [
        'CrediNet backend API for airtime, data, electricity, cable TV payments, transactions, and admin operations.',
        '',
        '### How to test',
        '1. Call **POST /auth/login** (or register + verify-otp) and copy the `accessToken`.',
        '2. Click **Authorize**, paste the token under **JWT-auth** (Bearer).',
        '3. Expand any endpoint, click **Try it out**, fill the request body / params, then **Execute**.',
        '',
        'For **POST /auth/refresh**, paste the `refreshToken` under **refreshToken** (cookie) or send it in the request body.',
      ].join('\n'),
    )
    .setVersion('1.0')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description:
          'Paste the accessToken from login (without the word Bearer).',
      },
      'JWT-auth',
    )
    .addCookieAuth(
      'accessToken',
      {
        type: 'apiKey',
        in: 'cookie',
        name: 'accessToken',
        description: 'JWT access token cookie set after login',
      },
      'accessToken',
    )
    .addCookieAuth(
      'refreshToken',
      {
        type: 'apiKey',
        in: 'cookie',
        name: 'refreshToken',
        description: 'JWT refresh token cookie set after login',
      },
      'refreshToken',
    )
    .addTag('Auth', 'Registration, login, OTP, and profile')
    .addTag('Airtime', 'Airtime recharge')
    .addTag('Data', 'Data bundles and plans')
    .addTag('Electricity', 'Electricity bill payments')
    .addTag('Cable', 'Cable TV subscriptions')
    .addTag('Education', 'Education exam pins (VTUGate)')
    .addTag('Wallet', 'Customer wallet, virtual accounts, and funding')
    .addTag('Payments', 'Payment verification and webhooks')
    .addTag('Transactions', 'User transaction history and receipts')
    .addTag('Admin', 'Admin dashboard and management')
    .addTag('Utility Provider', 'Active VTU provider (TopupBox / VTUGate)')
    .build();

  const document = SwaggerModule.createDocument(app, config);

  SwaggerModule.setup('api/docs', app, document, {
    customSiteTitle: 'CrediNet API Docs',
    swaggerOptions: {
      persistAuthorization: true,
      tagsSorter: 'alpha',
      operationsSorter: 'alpha',
      docExpansion: 'none',
    },
  });
}
