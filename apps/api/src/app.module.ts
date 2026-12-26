import { Module } from '@nestjs/common';
import { AuthModule } from './auth/auth.module';
import { CoreModule } from './common/core.module';
import { DocumentsModule } from './documents/documents.module';
import { HealthController } from './health/health.controller';
import { IngestionProcessor } from './ingestion/ingestion.processor';
import { config } from './config';
import { QueryModule } from './query/query.module';

@Module({
  imports: [CoreModule, AuthModule, DocumentsModule, QueryModule],
  controllers: [HealthController],
  // Normally ingestion runs in separate worker processes (worker.main.ts). RUN_WORKER_IN_API
  // embeds one in the API for single-instance deployments such as a free hosting tier.
  providers: config.ingestion.runInApi ? [IngestionProcessor] : [],
})
export class AppModule {}
