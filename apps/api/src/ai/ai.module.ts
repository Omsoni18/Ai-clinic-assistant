import { Global, Module } from '@nestjs/common';
import { GeminiService } from './gemini.service';
import { SttService } from './stt.service';

@Global()
@Module({ providers: [GeminiService, SttService], exports: [GeminiService, SttService] })
export class AiModule {}
