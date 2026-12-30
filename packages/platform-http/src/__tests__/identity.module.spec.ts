import { ServiceClientsModule } from '@nova-cbb/service-clients';
import { CurrentActor, CurrentUser } from '../common/auth/current-user';
import { GatewayIdentityResolver } from '../common/auth/gateway-identity.resolver';
import { IdentityModule } from '../common/auth/identity.module';
import { IdentityResolver } from '../common/auth/identity.resolver';

describe('IdentityModule', () => {
  it('can be imported independently by an HTTP app or asynchronous worker', () => {
    expect(Reflect.getMetadata('imports', IdentityModule)).toContain(ServiceClientsModule);
    expect(Reflect.getMetadata('providers', IdentityModule)).toEqual(
      expect.arrayContaining([GatewayIdentityResolver, IdentityResolver]),
    );
    expect(Reflect.getMetadata('exports', IdentityModule)).toEqual(
      expect.arrayContaining([ServiceClientsModule, GatewayIdentityResolver, IdentityResolver]),
    );
  });

  it('keeps CurrentUser as a compatible alias while exposing actor terminology', () => {
    expect(CurrentActor).toBe(CurrentUser);
  });
});
