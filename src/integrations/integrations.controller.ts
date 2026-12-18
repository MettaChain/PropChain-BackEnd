import { Controller, Get, Post, Body, Param, Query, UseGuards } from '@nestjs/common';
import { IntegrationsService } from './integrations.service';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RolesGuard } from '../auth/guards/roles.guard';
import { Roles } from '../auth/decorators/roles.decorator';
import { UserRole } from '../types/prisma.types';

@Controller('integrations')
@UseGuards(JwtAuthGuard)
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Get('mls/listings')
  searchMls(
    @Query('location') location?: string,
    @Query('minPrice') minPrice?: string,
    @Query('maxPrice') maxPrice?: string,
  ) {
    return this.integrations.searchMlsListings({
      location,
      minPrice: minPrice ? Number(minPrice) : undefined,
      maxPrice: maxPrice ? Number(maxPrice) : undefined,
    });
  }

  @Get('mls/listings/:mlsId')
  getMlsListing(@Param('mlsId') mlsId: string) {
    return this.integrations.getMlsListing(mlsId);
  }

  @Post('payments/process')
  processPayment(@Body() body: { amount: number; currency: string; token: string }) {
    return this.integrations.processPayment(body.amount, body.currency, body.token);
  }

  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN)
  @Post('payments/:transactionId/refund')
  refundPayment(@Param('transactionId') transactionId: string) {
    return this.integrations.refundPayment(transactionId);
  }

  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.AGENT)
  @Post('crm/contacts')
  createContact(
    @Body() body: { name: string; email: string; phone?: string; type: 'lead' | 'client' },
  ) {
    return this.integrations.createCrmContact(body);
  }

  @UseGuards(RolesGuard)
  @Roles(UserRole.ADMIN, UserRole.AGENT)
  @Get('crm/contacts/:id')
  getContact(@Param('id') id: string) {
    return this.integrations.getCrmContact(id);
  }
}
