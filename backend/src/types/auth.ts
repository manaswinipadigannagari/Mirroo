export interface UserIdentity {
  id: string;
  name: string;
  email: string;
}

export interface JwtIdentity extends UserIdentity {
  iat?: number;
  exp?: number;
}
