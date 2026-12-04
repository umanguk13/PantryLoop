-- LOCAL / DEMO ONLY. SYNTHETIC DATA. Never run against production.
-- Organization IDs are supplied before the organization memberships.
INSERT INTO organization.organization (
    id, organization_type, status, updated_at
)
VALUES
    ($1::uuid, 'DONOR', 'VERIFIED', now()),
    ($2::uuid, 'NGO', 'VERIFIED', now()),
    ($3::uuid, 'DELIVERY_PARTNER', 'VERIFIED', now())
ON CONFLICT (id) DO UPDATE
SET organization_type = EXCLUDED.organization_type,
    status = 'VERIFIED',
    updated_at = now();

INSERT INTO organization.public_profile (organization_id, display_name)
VALUES
    ($1::uuid, 'PantryLoop Demo Donor'),
    ($2::uuid, 'PantryLoop Demo NGO'),
    ($3::uuid, 'PantryLoop Demo Delivery Partner')
ON CONFLICT (organization_id) DO UPDATE
SET display_name = EXCLUDED.display_name;

INSERT INTO organization.membership (organization_id, user_id, role, status)
VALUES
    ($7::uuid, $1, 'DONOR_ADMIN', 'ACTIVE'),
    ($7::uuid, $2, 'DONOR_STAFF', 'ACTIVE'),
    ($8::uuid, $3, 'NGO_ADMIN', 'ACTIVE'),
    ($8::uuid, $4, 'NGO_STAFF', 'ACTIVE'),
    ($9::uuid, $5, 'DELIVERY_ADMIN', 'ACTIVE'),
    ($9::uuid, $6, 'DELIVERY_OPERATOR', 'ACTIVE')
ON CONFLICT (organization_id, user_id) WHERE status = 'ACTIVE'
DO UPDATE SET role = EXCLUDED.role;

INSERT INTO organization.platform_role_assignment (user_id, role)
VALUES ($1, 'PLATFORM_ADMIN')
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO organization.private_profile (organization_id, legal_name)
VALUES
    ($1::uuid, 'PantryLoop Demo Donor (Synthetic)'),
    ($2::uuid, 'PantryLoop Demo NGO (Synthetic)'),
    ($3::uuid, 'PantryLoop Demo Delivery Partner (Synthetic)')
ON CONFLICT (organization_id) DO NOTHING;
