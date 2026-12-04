# PantryLoop Product

Source of truth: PantryLoop Product, Architecture & Implementation Blueprint v2.0 (Phase 1 baseline).
LOCKED = approved. DESIGN IN SPEC = propose and document before coding. DEFERRED = not Phase 1.

## Product
AI-powered food rescue orchestration platform. Donors (restaurants, hotels, bakeries, supermarkets) list surplus food. Verified NGOs discover, reserve and collect it, either by self-pickup or through a delivery partner. Admins moderate. Tagline: Save Food. Feed People. Close the Loop.
Launch context: India-first, Gujarat-first, demo in Ahmedabad. All demo data is synthetic and labelled.

## Roles
PLATFORM_ADMIN, DONOR_ADMIN, DONOR_STAFF, NGO_ADMIN, NGO_STAFF, DELIVERY_ADMIN, DELIVERY_OPERATOR.

## Core workflow
Surplus food -> AI-assisted listing -> donor confirmation -> eligible NGO discovery and explainable match -> reservation -> self-pickup OR delivery -> donor handover / partner pickup -> recipient receipt -> verified completion -> impact.

## Phase scope
- P0: the MVP and the scalable foundation (see blueprint section 4).
- P1: AI assistant, full localization, forecasting, route optimization, messaging channels, masked calling.
- P2: multi-city, chains, POS, ESG, commercial plans.
- Out of Phase 1: food-safety certification, AI expiry/temperature/contamination detection, autonomous dispatch, payments, POS, government ID, public reputation scoring, split donations, Kubernetes, service mesh, Kafka.

## Claims
Never claim real NGO partnerships, meals delivered or food rescued without evidence. Impact estimates (meals, waste, CO2) are labelled estimates.
