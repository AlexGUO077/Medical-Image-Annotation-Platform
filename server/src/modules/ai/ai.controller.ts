import { BadRequestException, Body, Controller, Get, Header, Post, Query, Req, UseGuards } from '@nestjs/common';
import { AccessTokenGuard } from '../auth/access-token.guard';
import type { AuthenticatedRequest } from '../auth/auth.models';
import { AiSegmentService } from './ai-segment.service';

@Controller('ai')
@UseGuards(AccessTokenGuard)
export class AiController {
  constructor(private readonly segmentation: AiSegmentService) {}

  @Get('segment/availability')
  @Header('Cache-Control', 'no-store, private')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  availability(@Query() query: Record<string, unknown>) {
    if (Object.keys(query).length) throw new BadRequestException('AI 分割接口不接受查询参数');
    return { enabled: this.segmentation.available() };
  }

  @Post('segment')
  @Header('Cache-Control', 'no-store, private')
  @Header('Referrer-Policy', 'no-referrer')
  @Header('X-Content-Type-Options', 'nosniff')
  segment(@Req() request: AuthenticatedRequest, @Body() body: unknown, @Query() query: Record<string, unknown>) {
    if (Object.keys(query).length) throw new BadRequestException('AI 分割接口不接受查询参数');
    if (!request.user) throw new Error('Authenticated user missing');
    return this.segmentation.segment(request.user, body, request.ip ?? 'unknown');
  }
}
