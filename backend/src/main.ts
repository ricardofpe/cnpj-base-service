import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { APP_CONFIG } from './domain/ports/tokens';
import { AppConfig } from './infrastructure/config/app-config';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create(AppModule);
  const config = app.get<AppConfig>(APP_CONFIG);

  app.enableCors({
    origin: true,
    credentials: true,
  });

  await app.listen(config.port);
  console.log(
    `[Notorium API] Rodando em http://localhost:${config.port} | DB=${config.databaseDriver} | BackupStorage=${config.backupStorageDriver}`,
  );
}

bootstrap();
