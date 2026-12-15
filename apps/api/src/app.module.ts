import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AiModule } from './ai/ai.module';
import { AdminController } from './admin/admin.controller';
import { ClientController } from './client/client.controller';
import { SecurityController } from './security/security.controller';
import { AdminService } from './admin/admin.service';
import { PackagesController } from './packages/packages.controller';
import { PackagesService } from './packages/packages.service';
import { SubscriptionsService } from './plans/subscriptions.service';
import { PortalController } from './portal/portal.controller';
import { PortalService } from './portal/portal.service';
import { AppointmentsController } from './appointments/appointments.controller';
import { AppointmentsService } from './appointments/appointments.service';
import { BillingController, RazorpayWebhookController } from './billing/billing.controller';
import { BillingService } from './billing/billing.service';
import { RazorpayClient } from './billing/razorpay.client';
import { AuthController } from './auth/auth.controller';
import { AuthService } from './auth/auth.service';
import { ClinicsController } from './clinics/clinics.controller';
import { AuthGuard } from './common/auth';
import { ConsultationsController } from './consultations/consultations.controller';
import { ConsultationsService } from './consultations/consultations.service';
import { PdfService } from './consultations/pdf.service';
import { PrescriptionAiService } from './consultations/prescription-ai.service';
import { DbModule } from './db/db.module';
import { DrugsService } from './drugs/drugs.service';
import { HealthController } from './health.controller';
import { PatientsController } from './patients/patients.controller';
import { PatientsService } from './patients/patients.service';
import { RemindersController } from './reminders/reminders.controller';
import { RemindersService } from './reminders/reminders.service';
import { StorageService } from './storage/storage.service';
import { BotService } from './whatsapp/bot.service';
import { PrivacyController } from './privacy/privacy.controller';
import { PrivacyService } from './privacy/privacy.service';
import { FilesController } from './files/files.controller';
import { FilesService } from './files/files.service';
import { WaitlistController } from './waitlist/waitlist.controller';
import { WaitlistService } from './waitlist/waitlist.service';
import { ConsultationsLinks } from './whatsapp/consultations-links';
import { InboxController } from './whatsapp/inbox.controller';
import { MessagingService } from './whatsapp/messaging.service';
import { WebhookController } from './whatsapp/webhook.controller';
import { WhatsAppSender } from './whatsapp/whatsapp.sender';
import { DiscoveryController } from './discovery/discovery.controller';
import { DiscoveryService } from './discovery/discovery.service';
import { AssistantService } from './discovery/assistant.service';
import { ContactsAdminController, ContactReportsController, ContactsController } from './contacts/contacts.controller';
import { ContactsService } from './contacts/contacts.service';
import { ContactDelivery } from './contacts/contact-delivery';

@Module({
  imports: [DbModule, AiModule],
  controllers: [
    HealthController,
    AuthController,
    ClinicsController,
    PatientsController,
    AppointmentsController,
    WaitlistController,
    FilesController,
    PrivacyController,
    ConsultationsController,
    WebhookController,
    InboxController,
    RemindersController,
    BillingController,
    RazorpayWebhookController,
    AdminController,
    PortalController,
    PackagesController,
    DiscoveryController,
    ClientController,
    SecurityController,
    ContactsController,
    ContactReportsController,
    ContactsAdminController,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AuthGuard },
    AuthService,
    AdminService,
    PackagesService,
    SubscriptionsService,
    PortalService,
    PatientsService,
    AppointmentsService,
    WaitlistService,
    FilesService,
    PrivacyService,
    ConsultationsService,
    PrescriptionAiService,
    PdfService,
    DrugsService,
    StorageService,
    WhatsAppSender,
    MessagingService,
    BotService,
    ConsultationsLinks,
    RemindersService,
    BillingService,
    RazorpayClient,
    DiscoveryService,
    AssistantService,
    ContactsService,
    ContactDelivery,
  ],
})
export class AppModule {}
