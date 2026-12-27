import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { Auth, type AuthContext, Roles } from '../common/auth';
import { parse } from '../common/validate';
import { Role } from '../../generated/prisma/enums';
import { FilesService, MAX_FILE_BYTES, uploadInput } from './files.service';
import { MINUTE, RateLimit } from '../security/rate-limit.guard';

/** Clinical files: doctors and nurses (and owners). Receptionists and accountants have no access. */
@Controller()
export class FilesController {
  constructor(private readonly files: FilesService) {}

  @RateLimit('upload', 60, 10 * MINUTE)
  @Roles(Role.DOCTOR, Role.NURSE) @Post('patients/:id/files')
  // One byte over the limit lets the service give a clear "up to 10 MB" message.
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: MAX_FILE_BYTES + 1, files: 1 } }))
  upload(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @UploadedFile() file?: Express.Multer.File) {
    return this.files.upload(auth, id, parse(uploadInput, body), file?.buffer);
  }

  @Roles(Role.DOCTOR, Role.NURSE) @Get('patients/:id/files')
  list(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.files.list(auth, id);
  }

  @Roles(Role.DOCTOR, Role.NURSE) @Get('files/:id')
  async open(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res() res: Response) {
    const f = await this.files.open(auth, id);
    res
      .type(f.mimeType)
      .setHeader('Content-Disposition', `inline; filename="${f.filename}"`)
      .setHeader('Cache-Control', 'private, no-store')
      .setHeader('X-Content-Type-Options', 'nosniff')
      .send(f.data);
  }

  @Roles(Role.DOCTOR) @Delete('files/:id')
  remove(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.files.remove(auth, id);
  }
}
