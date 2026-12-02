import {
  ApiController,
  Body,
  Delete,
  Get,
  Param,
  Post,
  Results,
  Session,
  type MeghSession,
} from '@meghjs/core';
import { CreateContactDto } from '../dtos/contact.dto';
import { ContactService } from '../services/contact.service';

@ApiController('/')
export class ContactsController {
  constructor(private readonly contacts: ContactService) {}

  @Get()
  home() {
    return Results.Inertia('Home', { framework: 'Megh' });
  }

  @Get('/contacts')
  index() {
    return Results.Inertia('Contacts/Index', {
      contacts: this.contacts.all(),
      // Lazy: called only when sent, and skipped by partial reloads that
      // ask for other props.
      stats: () => this.contacts.stats(),
    });
  }

  @Get('/contacts/create')
  create() {
    return Results.Inertia('Contacts/Create');
  }

  /**
   * An invalid body throws a validation error. For Inertia requests Megh
   * flashes it to the session and redirects back, so the form page gets it
   * as `errors`.
   */
  @Post('/contacts')
  store(@Body() body: CreateContactDto, @Session() session: MeghSession) {
    const contact = this.contacts.create(body);
    session.flash('success', `Added ${contact.name}.`);
    return Results.Redirect('/contacts', 303);
  }

  /** A plain 302: Megh turns it into 303 for Inertia DELETE visits. */
  @Delete('/contacts/:id')
  destroy(@Param('id') id: number, @Session() session: MeghSession) {
    this.contacts.remove(Number(id));
    session.flash('success', 'Contact deleted.');
    return Results.Redirect('/contacts');
  }
}
