import { Global, Module } from '@nestjs/common';
import { GeminiService } from './gemini.service';
import { SttService } from './stt.service';
import { PolicyLogService } from './policy-log.service';

@Global()
@Module({ providers: [GeminiService, SttService, PolicyLogService], exports: [GeminiService, SttService, PolicyLogService] })
export class AiModule {}
