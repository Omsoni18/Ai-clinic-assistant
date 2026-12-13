import { Global, Module } from '@nestjs/common';
import { ClaudeService } from './claude.service';
import { SttService } from './stt.service';

@Global()
@Module({ providers: [ClaudeService, SttService], exports: [ClaudeService, SttService] })
export class AiModule {}
