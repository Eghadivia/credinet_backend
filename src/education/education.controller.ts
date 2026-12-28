import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from 'src/guard/jwt-auth.guard';
import {
  ApiBearerAuth,
  ApiBody,
  ApiCookieAuth,
  ApiOperation,
  ApiParam,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { EducationService } from './education.service';
import { CreateEducationDto } from './dto/education.dto';

@ApiTags('Education')
@Controller('education')
export class EducationController {
  constructor(private readonly educationService: EducationService) {}

  @Get('services')
  @ApiOperation({
    summary: 'List VTUGate education services (WAEC, NECO, etc.)',
  })
  @ApiQuery({
    name: 'search',
    required: false,
    description: 'Filter providers by name, provider, or service id',
    example: 'waec',
  })
  listServices(@Query('search') search?: string) {
    return this.educationService.listServices(search);
  }

  @Get('price/:serviceId')
  @ApiOperation({ summary: 'Get education pin price for a service_id' })
  @ApiParam({ name: 'serviceId', example: '136' })
  getPrice(@Param('serviceId') serviceId: string) {
    return this.educationService.getPrice(serviceId);
  }

  @UseGuards(JwtAuthGuard)
  @Post()
  @ApiBearerAuth('JWT-auth')
  @ApiCookieAuth('accessToken')
  @ApiOperation({ summary: 'Initiate education pin purchase payment' })
  @ApiBody({ type: CreateEducationDto })
  create(@Body() dto: CreateEducationDto, @Req() req: any) {
    return this.educationService.create(dto, req.user.id);
  }
}
