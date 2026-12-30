import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import { AppModule } from './app.module';
import { APP_CONFIG } from './domain/ports/tokens';
import { AppConfig } from './infrastructure/config/app-config';
import { RfbAutoUpdateService } from './rfb-update/application/services/rfb-auto-update.service';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const config = app.get<AppConfig>(APP_CONFIG);
  const updates = app.get(RfbAutoUpdateService);

   
  app.use((req: any, res: any, next: () => void) => {
    if (updates.status().maintenance && req.path !== '/api/rfb-update/status') {
      return res.status(503).json({ message: 'Base em atualização. Tente novamente após a conclusão.' });
    }
    const start = Date.now();
    res.on('finish', () => {
      const ms = Date.now() - start;
      const color = ms > 1000 ? '\x1b[31m' : ms > 300 ? '\x1b[33m' : '\x1b[32m';
      const reset = '\x1b[0m';
      const cached = res.getHeader('x-cache') === 'HIT' ? ' [cache]' : '';
      console.log(`${color}[HTTP] ${req.method} ${req.path} → ${res.statusCode} ${ms}ms${cached}${reset}`);
    });
    next();
  });

  app.enableCors({
    origin: true,
    credentials: true,
  });

  const swaggerConfig = new DocumentBuilder()
    .setTitle('CNPJ Base Service API')
    .setDescription('API de consulta, enriquecimento e manutenção da base nacional de CNPJs.')
    .setVersion('1.0')
    .build();
  const swaggerDocument = SwaggerModule.createDocument(app, swaggerConfig);
  SwaggerModule.setup('api/docs', app, swaggerDocument, {
    jsonDocumentUrl: 'api/docs-json',
  });

  await app.listen(config.port);
  console.log(
    `[Base CNPJ API] Rodando em http://localhost:${config.port} | DB=${config.databaseDriver} | BackupStorage=${config.backupStorageDriver}`,
  );
  console.log(`[Swagger] Documentação em http://localhost:${config.port}/api/docs`);
}

bootstrap();
