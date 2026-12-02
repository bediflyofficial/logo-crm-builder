
CREATE TABLE public.ai_global_settings (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  integration_enabled boolean NOT NULL DEFAULT false,
  emergency_stop boolean NOT NULL DEFAULT false,
  maintenance_message text NOT NULL DEFAULT 'AI generation is temporarily paused for maintenance. Please try again later.',
  monthly_budget_usd numeric(12,2),
  daily_budget_usd numeric(12,2),
  max_concurrent_jobs integer NOT NULL DEFAULT 5 CHECK (max_concurrent_jobs BETWEEN 1 AND 500),
  max_requests_per_user_hour integer NOT NULL DEFAULT 30 CHECK (max_requests_per_user_hour BETWEEN 1 AND 10000),
  max_requests_per_workspace_hour integer NOT NULL DEFAULT 60 CHECK (max_requests_per_workspace_hour BETWEEN 1 AND 100000),
  max_image_generations_daily integer CHECK (max_image_generations_daily IS NULL OR max_image_generations_daily >= 0),
  max_video_generations_daily integer CHECK (max_video_generations_daily IS NULL OR max_video_generations_daily >= 0),
  credits_per_usd numeric(12,4) CHECK (credits_per_usd IS NULL OR credits_per_usd > 0),
  refund_failed_generations boolean NOT NULL DEFAULT true,
  last_verified_at timestamptz,
  last_verification_status text,
  last_verification_error text,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.ai_global_settings (id) VALUES (true);

CREATE TABLE public.ai_models (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  provider text NOT NULL DEFAULT 'Higgsfield AI',
  endpoint_path text NOT NULL UNIQUE CHECK (endpoint_path ~ '^[a-z0-9][a-z0-9._/-]*$' AND endpoint_path !~ '\.\.'),
  generation_type text NOT NULL CHECK (generation_type IN ('image','video')),
  generation_mode text NOT NULL,
  params_schema jsonb NOT NULL DEFAULT '[]'::jsonb,
  docs_url text,
  verification_status text NOT NULL DEFAULT 'documented' CHECK (verification_status IN ('documented','unverified','live_verified')),
  pricing_method text NOT NULL DEFAULT 'fixed' CHECK (pricing_method IN ('fixed','cost_based')),
  base_credits integer CHECK (base_credits IS NULL OR base_credits > 0),
  min_credits integer NOT NULL DEFAULT 1 CHECK (min_credits >= 1),
  duration_multipliers jsonb NOT NULL DEFAULT '{}'::jsonb,
  resolution_multipliers jsonb NOT NULL DEFAULT '{}'::jsonb,
  audio_multiplier numeric(8,3) NOT NULL DEFAULT 1 CHECK (audio_multiplier > 0),
  reference_adjustment integer NOT NULL DEFAULT 0,
  charge_per_output boolean NOT NULL DEFAULT false,
  markup_percent numeric(8,2) NOT NULL DEFAULT 0 CHECK (markup_percent >= 0),
  provider_cost_estimate_usd numeric(12,4),
  pricing_verified boolean NOT NULL DEFAULT false,
  enabled boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.ai_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  price_amount numeric(12,2) NOT NULL DEFAULT 0 CHECK (price_amount >= 0),
  currency text NOT NULL DEFAULT 'INR' CHECK (currency ~ '^[A-Z]{3}$'),
  billing_cycle text NOT NULL DEFAULT 'monthly' CHECK (billing_cycle IN ('monthly','yearly')),
  monthly_credits integer NOT NULL DEFAULT 0 CHECK (monthly_credits >= 0),
  allowed_model_ids uuid[] NOT NULL DEFAULT '{}',
  allow_image boolean NOT NULL DEFAULT true,
  allow_video boolean NOT NULL DEFAULT true,
  max_video_duration integer CHECK (max_video_duration IS NULL OR max_video_duration > 0),
  allowed_resolutions text[] NOT NULL DEFAULT '{}',
  daily_credit_limit integer CHECK (daily_credit_limit IS NULL OR daily_credit_limit > 0),
  monthly_credit_limit integer CHECK (monthly_credit_limit IS NULL OR monthly_credit_limit > 0),
  rollover_policy text NOT NULL DEFAULT 'none' CHECK (rollover_policy IN ('none','full','capped')),
  rollover_cap integer CHECK (rollover_cap IS NULL OR rollover_cap >= 0),
  overage_allowed boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','archived')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.ai_workspace_access (
  organization_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  access_status text NOT NULL DEFAULT 'disabled' CHECK (access_status IN ('enabled','disabled','suspended')),
  members_can_generate boolean NOT NULL DEFAULT true,
  plan_id uuid REFERENCES public.ai_plans(id) ON DELETE SET NULL,
  subscription_status text NOT NULL DEFAULT 'none' CHECK (subscription_status IN ('none','active','expired','suspended')),
  subscription_start timestamptz,
  subscription_end timestamptz,
  wallet_status text NOT NULL DEFAULT 'active' CHECK (wallet_status IN ('active','suspended')),
  daily_credit_limit integer CHECK (daily_credit_limit IS NULL OR daily_credit_limit > 0),
  monthly_credit_limit integer CHECK (monthly_credit_limit IS NULL OR monthly_credit_limit > 0),
  credit_expiry_days integer CHECK (credit_expiry_days IS NULL OR credit_expiry_days > 0),
  rollover_policy text CHECK (rollover_policy IS NULL OR rollover_policy IN ('none','full','capped')),
  consumption_priority text[] NOT NULL DEFAULT ARRAY['subscription','bonus','purchased'],
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (consumption_priority <@ ARRAY['subscription','bonus','purchased'] AND cardinality(consumption_priority) = 3)
);
CREATE INDEX ai_workspace_access_plan_idx ON public.ai_workspace_access(plan_id);

CREATE TABLE public.ai_credit_buckets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('subscription','bonus','purchased')),
  granted integer NOT NULL CHECK (granted > 0),
  remaining integer NOT NULL CHECK (remaining >= 0 AND remaining <= granted),
  expires_at timestamptz,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_credit_buckets_org_idx ON public.ai_credit_buckets(organization_id, kind, expires_at);

CREATE TABLE public.ai_generations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  model_id uuid REFERENCES public.ai_models(id) ON DELETE SET NULL,
  model_name text NOT NULL,
  endpoint_path text NOT NULL,
  generation_type text NOT NULL CHECK (generation_type IN ('image','video')),
  prompt text NOT NULL,
  params jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key uuid NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved','submit_uncertain','queued','in_progress','completed','failed','nsfw','canceled')),
  provider_request_id text UNIQUE,
  credits_reserved integer NOT NULL CHECK (credits_reserved > 0),
  credits_charged integer NOT NULL DEFAULT 0,
  credits_refunded integer NOT NULL DEFAULT 0,
  allocations jsonb NOT NULL DEFAULT '[]'::jsonb,
  provider_cost_estimate_usd numeric(12,4),
  provider_cost_actual_usd numeric(12,4),
  provider_billed boolean,
  error_code text,
  error_message text,
  media_saved boolean NOT NULL DEFAULT false,
  submitted_at timestamptz,
  completed_at timestamptz,
  last_polled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_generations_org_created_idx ON public.ai_generations(organization_id, created_at DESC);
CREATE INDEX ai_generations_status_idx ON public.ai_generations(status) WHERE status IN ('reserved','submit_uncertain','queued','in_progress');
CREATE INDEX ai_generations_user_idx ON public.ai_generations(user_id, created_at DESC);
CREATE INDEX ai_generations_model_idx ON public.ai_generations(model_id);

CREATE TABLE public.ai_credit_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  generation_id uuid REFERENCES public.ai_generations(id) ON DELETE SET NULL,
  bucket_id uuid REFERENCES public.ai_credit_buckets(id) ON DELETE SET NULL,
  credit_kind text CHECK (credit_kind IS NULL OR credit_kind IN ('subscription','bonus','purchased')),
  transaction_type text NOT NULL CHECK (transaction_type IN ('allocation','bonus','purchase','manual_deduction','reservation','charge','refund','expiry','renewal')),
  amount integer NOT NULL,
  balance_after integer NOT NULL CHECK (balance_after >= 0),
  reason text,
  actor_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_credit_transactions_org_idx ON public.ai_credit_transactions(organization_id, created_at DESC);
CREATE INDEX ai_credit_transactions_generation_idx ON public.ai_credit_transactions(generation_id);
CREATE INDEX ai_credit_transactions_bucket_idx ON public.ai_credit_transactions(bucket_id);

CREATE TABLE public.ai_media (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  generation_id uuid REFERENCES public.ai_generations(id) ON DELETE SET NULL,
  user_id uuid NOT NULL,
  media_type text NOT NULL CHECK (media_type IN ('image','video')),
  storage_path text NOT NULL UNIQUE,
  mime_type text NOT NULL,
  file_name text NOT NULL,
  size_bytes bigint NOT NULL DEFAULT 0,
  saved_to_library boolean NOT NULL DEFAULT false,
  deleted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_media_org_idx ON public.ai_media(organization_id, created_at DESC);
CREATE INDEX ai_media_generation_idx ON public.ai_media(generation_id);

CREATE TABLE public.ai_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  plan_id uuid REFERENCES public.ai_plans(id) ON DELETE SET NULL,
  payment_kind text NOT NULL CHECK (payment_kind IN ('subscription','credit_pack')),
  amount numeric(12,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  paid_at timestamptz NOT NULL,
  reference text NOT NULL,
  note text,
  used_for_renewal_at timestamptz,
  recorded_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_payments_org_idx ON public.ai_payments(organization_id, paid_at DESC);
CREATE INDEX ai_payments_plan_idx ON public.ai_payments(plan_id);

CREATE TABLE public.ai_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  alert_key text NOT NULL UNIQUE,
  organization_id uuid REFERENCES public.organizations(id) ON DELETE CASCADE,
  kind text NOT NULL,
  severity text NOT NULL DEFAULT 'warning' CHECK (severity IN ('info','warning','critical')),
  message text NOT NULL,
  acknowledged_at timestamptz,
  acknowledged_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_alerts_created_idx ON public.ai_alerts(created_at DESC);
CREATE INDEX ai_alerts_org_idx ON public.ai_alerts(organization_id);

GRANT ALL ON public.ai_global_settings, public.ai_models, public.ai_plans, public.ai_workspace_access,
  public.ai_credit_buckets, public.ai_generations, public.ai_credit_transactions, public.ai_media,
  public.ai_payments, public.ai_alerts TO service_role;
REVOKE ALL ON public.ai_global_settings, public.ai_models, public.ai_plans, public.ai_workspace_access,
  public.ai_credit_buckets, public.ai_generations, public.ai_credit_transactions, public.ai_media,
  public.ai_payments, public.ai_alerts FROM anon, authenticated;
ALTER TABLE public.ai_global_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_models ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_workspace_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_credit_buckets ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_generations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_credit_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_alerts ENABLE ROW LEVEL SECURITY;
COMMENT ON TABLE public.ai_credit_buckets IS 'Server-only. Browser access goes through /api/public/ai with per-request authorization.';

-- Ledger rows are append-only.
CREATE OR REPLACE FUNCTION public.ai_block_ledger_mutation() RETURNS trigger
LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN RAISE EXCEPTION 'AI credit ledger entries cannot be changed or deleted'; END $$;
CREATE TRIGGER ai_credit_transactions_append_only BEFORE UPDATE OR DELETE ON public.ai_credit_transactions
FOR EACH ROW EXECUTE FUNCTION public.ai_block_ledger_mutation();

CREATE OR REPLACE FUNCTION public.ai_balance(_organization_id uuid) RETURNS integer
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
  SELECT coalesce(sum(remaining), 0)::integer FROM public.ai_credit_buckets
  WHERE organization_id = _organization_id AND (expires_at IS NULL OR expires_at > now())
$$;

-- Atomically checks every rule and reserves credits for one generation.
CREATE OR REPLACE FUNCTION public.ai_reserve_generation(
  _organization_id uuid, _user_id uuid, _model_id uuid, _credits integer, _prompt text,
  _params jsonb, _idempotency_key uuid, _cost_estimate numeric
) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  g public.ai_global_settings%ROWTYPE;
  a public.ai_workspace_access%ROWTYPE;
  p public.ai_plans%ROWTYPE;
  m public.ai_models%ROWTYPE;
  existing uuid;
  balance integer;
  need integer := _credits;
  take integer;
  b record;
  allocs jsonb := '[]'::jsonb;
  gen_id uuid := gen_random_uuid();
  used_day integer; used_month integer; daily_limit integer; monthly_limit integer;
  spend_day numeric; spend_month numeric; running integer; n integer; kind_order text[];
BEGIN
  IF _credits IS NULL OR _credits <= 0 THEN RAISE EXCEPTION 'AI_PRICE_UNAVAILABLE'; END IF;
  SELECT id INTO existing FROM public.ai_generations WHERE idempotency_key = _idempotency_key;
  IF existing IS NOT NULL THEN
    IF NOT EXISTS (SELECT 1 FROM public.ai_generations WHERE id = existing AND organization_id = _organization_id AND user_id = _user_id) THEN
      RAISE EXCEPTION 'AI_DUPLICATE_KEY';
    END IF;
    RETURN existing;
  END IF;

  SELECT * INTO a FROM public.ai_workspace_access WHERE organization_id = _organization_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AI_ACCESS_DISABLED'; END IF;
  SELECT * INTO g FROM public.ai_global_settings WHERE id;
  IF NOT g.integration_enabled OR g.emergency_stop THEN RAISE EXCEPTION 'AI_GLOBAL_DISABLED'; END IF;
  IF a.access_status <> 'enabled' THEN RAISE EXCEPTION 'AI_ACCESS_DISABLED'; END IF;
  IF a.subscription_status <> 'active' OR (a.subscription_end IS NOT NULL AND a.subscription_end <= now()) THEN
    RAISE EXCEPTION 'AI_SUBSCRIPTION_INACTIVE';
  END IF;
  IF a.wallet_status <> 'active' THEN RAISE EXCEPTION 'AI_WALLET_SUSPENDED'; END IF;
  SELECT * INTO p FROM public.ai_plans WHERE id = a.plan_id;
  IF NOT FOUND OR p.status <> 'active' THEN RAISE EXCEPTION 'AI_SUBSCRIPTION_INACTIVE'; END IF;
  SELECT * INTO m FROM public.ai_models WHERE id = _model_id;
  IF NOT FOUND OR NOT m.enabled THEN RAISE EXCEPTION 'AI_MODEL_UNAVAILABLE'; END IF;
  IF NOT (_model_id = ANY (p.allowed_model_ids)) THEN RAISE EXCEPTION 'AI_MODEL_NOT_IN_PLAN'; END IF;
  IF (m.generation_type = 'image' AND NOT p.allow_image) OR (m.generation_type = 'video' AND NOT p.allow_video) THEN
    RAISE EXCEPTION 'AI_MODEL_NOT_IN_PLAN';
  END IF;
  IF m.generation_type = 'video' AND p.max_video_duration IS NOT NULL
     AND coalesce((_params->>'duration')::numeric, 0) > p.max_video_duration THEN
    RAISE EXCEPTION 'AI_SETTING_NOT_IN_PLAN';
  END IF;
  IF cardinality(p.allowed_resolutions) > 0 AND _params ? 'resolution'
     AND NOT ((_params->>'resolution') = ANY (p.allowed_resolutions)) THEN
    RAISE EXCEPTION 'AI_SETTING_NOT_IN_PLAN';
  END IF;

  SELECT count(*) INTO n FROM public.ai_generations
   WHERE status IN ('reserved','submit_uncertain','queued','in_progress');
  IF n >= g.max_concurrent_jobs THEN RAISE EXCEPTION 'AI_CONCURRENCY_LIMIT'; END IF;
  SELECT count(*) INTO n FROM public.ai_generations WHERE user_id = _user_id AND created_at > now() - interval '1 hour';
  IF n >= g.max_requests_per_user_hour THEN RAISE EXCEPTION 'AI_RATE_LIMIT'; END IF;
  SELECT count(*) INTO n FROM public.ai_generations WHERE organization_id = _organization_id AND created_at > now() - interval '1 hour';
  IF n >= g.max_requests_per_workspace_hour THEN RAISE EXCEPTION 'AI_RATE_LIMIT'; END IF;
  IF m.generation_type = 'image' AND g.max_image_generations_daily IS NOT NULL THEN
    SELECT count(*) INTO n FROM public.ai_generations WHERE generation_type = 'image' AND created_at >= date_trunc('day', now()) AND status NOT IN ('failed','nsfw','canceled');
    IF n >= g.max_image_generations_daily THEN RAISE EXCEPTION 'AI_PLATFORM_LIMIT'; END IF;
  END IF;
  IF m.generation_type = 'video' AND g.max_video_generations_daily IS NOT NULL THEN
    SELECT count(*) INTO n FROM public.ai_generations WHERE generation_type = 'video' AND created_at >= date_trunc('day', now()) AND status NOT IN ('failed','nsfw','canceled');
    IF n >= g.max_video_generations_daily THEN RAISE EXCEPTION 'AI_PLATFORM_LIMIT'; END IF;
  END IF;

  SELECT coalesce(sum(provider_cost_estimate_usd), 0) INTO spend_day FROM public.ai_generations
   WHERE created_at >= date_trunc('day', now()) AND status NOT IN ('failed','nsfw','canceled');
  SELECT coalesce(sum(provider_cost_estimate_usd), 0) INTO spend_month FROM public.ai_generations
   WHERE created_at >= date_trunc('month', now()) AND status NOT IN ('failed','nsfw','canceled');
  IF (g.daily_budget_usd IS NOT NULL OR g.monthly_budget_usd IS NOT NULL) AND _cost_estimate IS NULL THEN
    RAISE EXCEPTION 'AI_BUDGET_UNKNOWN_COST';
  END IF;
  IF g.daily_budget_usd IS NOT NULL AND spend_day + _cost_estimate > g.daily_budget_usd THEN RAISE EXCEPTION 'AI_BUDGET_REACHED'; END IF;
  IF g.monthly_budget_usd IS NOT NULL AND spend_month + _cost_estimate > g.monthly_budget_usd THEN RAISE EXCEPTION 'AI_BUDGET_REACHED'; END IF;

  daily_limit := coalesce(a.daily_credit_limit, p.daily_credit_limit);
  monthly_limit := coalesce(a.monthly_credit_limit, p.monthly_credit_limit);
  SELECT coalesce(sum(credits_reserved - credits_refunded), 0) INTO used_day FROM public.ai_generations
   WHERE organization_id = _organization_id AND created_at >= date_trunc('day', now());
  SELECT coalesce(sum(credits_reserved - credits_refunded), 0) INTO used_month FROM public.ai_generations
   WHERE organization_id = _organization_id AND created_at >= date_trunc('month', now());
  IF daily_limit IS NOT NULL AND used_day + _credits > daily_limit THEN RAISE EXCEPTION 'AI_DAILY_LIMIT'; END IF;
  IF monthly_limit IS NOT NULL AND used_month + _credits > monthly_limit THEN RAISE EXCEPTION 'AI_MONTHLY_LIMIT'; END IF;

  PERFORM 1 FROM public.ai_credit_buckets WHERE organization_id = _organization_id FOR UPDATE;
  balance := public.ai_balance(_organization_id);
  IF balance < _credits THEN RAISE EXCEPTION 'AI_INSUFFICIENT:%', balance; END IF;

  INSERT INTO public.ai_generations (id, organization_id, user_id, model_id, model_name, endpoint_path, generation_type,
    prompt, params, idempotency_key, credits_reserved, provider_cost_estimate_usd)
  VALUES (gen_id, _organization_id, _user_id, _model_id, m.name, m.endpoint_path, m.generation_type,
    _prompt, coalesce(_params, '{}'::jsonb), _idempotency_key, _credits, _cost_estimate);

  kind_order := a.consumption_priority;
  running := balance;
  FOR b IN
    SELECT * FROM public.ai_credit_buckets
     WHERE organization_id = _organization_id AND remaining > 0 AND (expires_at IS NULL OR expires_at > now())
     ORDER BY array_position(kind_order, kind), expires_at NULLS LAST, created_at
  LOOP
    EXIT WHEN need = 0;
    take := least(need, b.remaining);
    UPDATE public.ai_credit_buckets SET remaining = remaining - take WHERE id = b.id;
    need := need - take;
    running := running - take;
    allocs := allocs || jsonb_build_object('bucket_id', b.id, 'kind', b.kind, 'amount', take);
    INSERT INTO public.ai_credit_transactions (organization_id, generation_id, bucket_id, credit_kind, transaction_type, amount, balance_after, actor_id)
    VALUES (_organization_id, gen_id, b.id, b.kind, 'reservation', -take, running, _user_id);
  END LOOP;
  IF need > 0 THEN RAISE EXCEPTION 'AI_INSUFFICIENT:%', balance; END IF;
  UPDATE public.ai_generations SET allocations = allocs WHERE id = gen_id;
  RETURN gen_id;
END $$;

-- Moves a generation to a terminal state once and refunds failed/rejected/canceled work.
CREATE OR REPLACE FUNCTION public.ai_settle_generation(
  _generation_id uuid, _status text, _error_code text, _error_message text, _provider_billed boolean
) RETURNS public.ai_generations
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  gen public.ai_generations%ROWTYPE;
  refund boolean;
  al jsonb;
  running integer;
BEGIN
  IF _status NOT IN ('completed','failed','nsfw','canceled') THEN RAISE EXCEPTION 'AI_INVALID_STATUS'; END IF;
  SELECT * INTO gen FROM public.ai_generations WHERE id = _generation_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'AI_GENERATION_NOT_FOUND'; END IF;
  IF gen.status IN ('completed','failed','nsfw','canceled') THEN RETURN gen; END IF;
  SELECT refund_failed_generations INTO refund FROM public.ai_global_settings WHERE id;
  IF _status = 'completed' THEN
    running := public.ai_balance(gen.organization_id);
    INSERT INTO public.ai_credit_transactions (organization_id, generation_id, transaction_type, amount, balance_after, reason)
    VALUES (gen.organization_id, gen.id, 'charge', 0, running, 'Generation completed; reserved credits charged');
    UPDATE public.ai_generations SET status = 'completed', credits_charged = credits_reserved, provider_billed = coalesce(_provider_billed, true),
      completed_at = now(), updated_at = now(), error_code = NULL, error_message = NULL WHERE id = gen.id RETURNING * INTO gen;
    RETURN gen;
  END IF;
  IF refund OR _status = 'canceled' THEN
    PERFORM 1 FROM public.ai_credit_buckets WHERE organization_id = gen.organization_id FOR UPDATE;
    FOR al IN SELECT * FROM jsonb_array_elements(gen.allocations) LOOP
      UPDATE public.ai_credit_buckets SET remaining = least(granted, remaining + (al->>'amount')::integer)
       WHERE id = (al->>'bucket_id')::uuid;
      running := public.ai_balance(gen.organization_id);
      INSERT INTO public.ai_credit_transactions (organization_id, generation_id, bucket_id, credit_kind, transaction_type, amount, balance_after, reason)
      VALUES (gen.organization_id, gen.id, (al->>'bucket_id')::uuid, al->>'kind', 'refund', (al->>'amount')::integer, running,
        'Refund for ' || _status || ' generation');
    END LOOP;
    UPDATE public.ai_generations SET credits_refunded = credits_reserved WHERE id = gen.id;
  ELSE
    UPDATE public.ai_generations SET credits_charged = credits_reserved WHERE id = gen.id;
  END IF;
  UPDATE public.ai_generations SET status = _status, provider_billed = coalesce(_provider_billed, false),
    error_code = _error_code, error_message = left(_error_message, 300), completed_at = now(), updated_at = now()
   WHERE id = gen.id RETURNING * INTO gen;
  RETURN gen;
END $$;

-- Master Admin credit grant (positive) or deduction (negative), always with a reason.
CREATE OR REPLACE FUNCTION public.ai_adjust_credits(
  _organization_id uuid, _kind text, _amount integer, _expires_at timestamptz, _reason text, _actor_id uuid
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  need integer; take integer; b record; running integer; new_id uuid; kind_order text[];
BEGIN
  IF _amount IS NULL OR _amount = 0 THEN RAISE EXCEPTION 'AI_INVALID_AMOUNT'; END IF;
  IF coalesce(length(trim(_reason)), 0) < 3 THEN RAISE EXCEPTION 'AI_REASON_REQUIRED'; END IF;
  IF _kind NOT IN ('subscription','bonus','purchased') THEN RAISE EXCEPTION 'AI_INVALID_KIND'; END IF;
  INSERT INTO public.ai_workspace_access (organization_id) VALUES (_organization_id) ON CONFLICT DO NOTHING;
  SELECT consumption_priority INTO kind_order FROM public.ai_workspace_access WHERE organization_id = _organization_id FOR UPDATE;
  PERFORM 1 FROM public.ai_credit_buckets WHERE organization_id = _organization_id FOR UPDATE;
  IF _amount > 0 THEN
    INSERT INTO public.ai_credit_buckets (organization_id, kind, granted, remaining, expires_at, note)
    VALUES (_organization_id, _kind, _amount, _amount, _expires_at, left(_reason, 300)) RETURNING id INTO new_id;
    running := public.ai_balance(_organization_id);
    INSERT INTO public.ai_credit_transactions (organization_id, bucket_id, credit_kind, transaction_type, amount, balance_after, reason, actor_id)
    VALUES (_organization_id, new_id, _kind, CASE _kind WHEN 'bonus' THEN 'bonus' WHEN 'purchased' THEN 'purchase' ELSE 'allocation' END,
      _amount, running, left(_reason, 300), _actor_id);
    RETURN running;
  END IF;
  need := -_amount;
  IF public.ai_balance(_organization_id) < need THEN RAISE EXCEPTION 'AI_INSUFFICIENT:%', public.ai_balance(_organization_id); END IF;
  FOR b IN SELECT * FROM public.ai_credit_buckets
     WHERE organization_id = _organization_id AND remaining > 0 AND (expires_at IS NULL OR expires_at > now())
     ORDER BY (kind <> _kind), array_position(kind_order, kind), expires_at NULLS LAST, created_at
  LOOP
    EXIT WHEN need = 0;
    take := least(need, b.remaining);
    UPDATE public.ai_credit_buckets SET remaining = remaining - take WHERE id = b.id;
    need := need - take;
    running := public.ai_balance(_organization_id);
    INSERT INTO public.ai_credit_transactions (organization_id, bucket_id, credit_kind, transaction_type, amount, balance_after, reason, actor_id)
    VALUES (_organization_id, b.id, b.kind, 'manual_deduction', -take, running, left(_reason, 300), _actor_id);
  END LOOP;
  RETURN public.ai_balance(_organization_id);
END $$;

-- Starts a new billing period: applies rollover to old subscription credits and grants the plan allowance.
CREATE OR REPLACE FUNCTION public.ai_renew_subscription(
  _organization_id uuid, _reason text, _actor_id uuid, _payment_id uuid
) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  a public.ai_workspace_access%ROWTYPE; p public.ai_plans%ROWTYPE; b record; policy text; cap integer;
  keep integer; carried integer := 0; running integer; period interval; new_end timestamptz; new_id uuid;
BEGIN
  IF coalesce(length(trim(_reason)), 0) < 3 THEN RAISE EXCEPTION 'AI_REASON_REQUIRED'; END IF;
  SELECT * INTO a FROM public.ai_workspace_access WHERE organization_id = _organization_id FOR UPDATE;
  IF NOT FOUND OR a.plan_id IS NULL THEN RAISE EXCEPTION 'AI_NO_PLAN'; END IF;
  SELECT * INTO p FROM public.ai_plans WHERE id = a.plan_id;
  IF p.status <> 'active' THEN RAISE EXCEPTION 'AI_PLAN_NOT_ACTIVE'; END IF;
  IF _payment_id IS NOT NULL THEN
    UPDATE public.ai_payments SET used_for_renewal_at = now()
     WHERE id = _payment_id AND organization_id = _organization_id AND used_for_renewal_at IS NULL;
    IF NOT FOUND THEN RAISE EXCEPTION 'AI_PAYMENT_INVALID'; END IF;
  END IF;
  policy := coalesce(a.rollover_policy, p.rollover_policy);
  cap := coalesce(p.rollover_cap, 0);
  PERFORM 1 FROM public.ai_credit_buckets WHERE organization_id = _organization_id FOR UPDATE;
  FOR b IN SELECT * FROM public.ai_credit_buckets
    WHERE organization_id = _organization_id AND kind = 'subscription' AND remaining > 0 AND (expires_at IS NULL OR expires_at > now())
    ORDER BY created_at
  LOOP
    keep := CASE policy WHEN 'full' THEN b.remaining WHEN 'capped' THEN greatest(0, least(b.remaining, cap - carried)) ELSE 0 END;
    carried := carried + keep;
    IF keep < b.remaining THEN
      UPDATE public.ai_credit_buckets SET remaining = keep WHERE id = b.id;
      running := public.ai_balance(_organization_id);
      INSERT INTO public.ai_credit_transactions (organization_id, bucket_id, credit_kind, transaction_type, amount, balance_after, reason, actor_id)
      VALUES (_organization_id, b.id, 'subscription', 'expiry', keep - b.remaining, running, 'Unused credits expired at renewal (' || policy || ' rollover)', _actor_id);
    END IF;
  END LOOP;
  period := CASE p.billing_cycle WHEN 'yearly' THEN interval '1 year' ELSE interval '1 month' END;
  new_end := now() + period;
  IF p.monthly_credits > 0 THEN
    INSERT INTO public.ai_credit_buckets (organization_id, kind, granted, remaining, expires_at, note)
    VALUES (_organization_id, 'subscription', p.monthly_credits, p.monthly_credits,
      CASE WHEN a.credit_expiry_days IS NOT NULL THEN now() + make_interval(days => a.credit_expiry_days) ELSE now() + interval '1 month' END,
      p.name || ' allowance') RETURNING id INTO new_id;
    running := public.ai_balance(_organization_id);
    INSERT INTO public.ai_credit_transactions (organization_id, bucket_id, credit_kind, transaction_type, amount, balance_after, reason, actor_id)
    VALUES (_organization_id, new_id, 'subscription', 'renewal', p.monthly_credits, running, left(_reason, 300), _actor_id);
  END IF;
  UPDATE public.ai_workspace_access SET subscription_status = 'active', subscription_start = now(), subscription_end = new_end,
    updated_by = _actor_id, updated_at = now() WHERE organization_id = _organization_id;
  RETURN public.ai_balance(_organization_id);
END $$;

REVOKE ALL ON FUNCTION public.ai_balance(uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_reserve_generation(uuid, uuid, uuid, integer, text, jsonb, uuid, numeric) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_settle_generation(uuid, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_adjust_credits(uuid, text, integer, timestamptz, text, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_renew_subscription(uuid, text, uuid, uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_block_ledger_mutation() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_balance(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_reserve_generation(uuid, uuid, uuid, integer, text, jsonb, uuid, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_settle_generation(uuid, text, text, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_adjust_credits(uuid, text, integer, timestamptz, text, uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_renew_subscription(uuid, text, uuid, uuid) TO service_role;

INSERT INTO public.ai_models (name, description, endpoint_path, generation_type, generation_mode, params_schema, docs_url, verification_status) VALUES
('Higgsfield Soul (standard)', 'Higgsfield Soul text-to-image.', 'higgsfield-ai/soul/standard', 'image', 'text-to-image',
 '[{"key":"num_images","label":"Number of images","type":"number","min":1,"max":4,"step":1,"default":1},{"key":"resolution","label":"Resolution","type":"select","options":["2K","4K"],"default":"2K"},{"key":"aspect_ratio","label":"Aspect ratio","type":"select","options":["1:1","4:3","3:4","3:2","2:3","5:4","4:5","16:9","9:16","21:9"],"default":"4:3"}]'::jsonb,
 'https://docs.higgsfield.ai/docs/openapi.json', 'documented'),
('Kling 2.5 Turbo Pro — text to video', 'Kling video generation from a text prompt.', 'kling-video/v2.5-turbo/pro/text-to-video', 'video', 'text-to-video',
 '[{"key":"duration","label":"Duration (seconds)","type":"select","options":[5,10],"default":5},{"key":"cfg_scale","label":"Prompt adherence","type":"number","min":0,"max":1,"step":0.1,"default":0.5},{"key":"negative_prompt","label":"Negative prompt","type":"textarea","default":""}]'::jsonb,
 'https://docs.higgsfield.ai/docs/openapi.json', 'documented'),
('Kling 2.5 Turbo Pro — image to video', 'Animate a reference image with Kling.', 'kling-video/v2.5-turbo/pro/image-to-video', 'video', 'image-to-video',
 '[{"key":"image_url","label":"Reference image","type":"image_url","required":true},{"key":"duration","label":"Duration (seconds)","type":"select","options":[5,10],"default":5},{"key":"cfg_scale","label":"Prompt adherence","type":"number","min":0,"max":1,"step":0.1,"default":0.5},{"key":"negative_prompt","label":"Negative prompt","type":"textarea","default":""}]'::jsonb,
 'https://docs.higgsfield.ai/docs/openapi.json', 'documented'),
('Kling 2.5 Turbo Standard — image to video', 'Animate a reference image with Kling (standard).', 'kling-video/v2.5-turbo/standard/image-to-video', 'video', 'image-to-video',
 '[{"key":"image_url","label":"Reference image","type":"image_url","required":true},{"key":"duration","label":"Duration (seconds)","type":"select","options":[5,10],"default":5},{"key":"cfg_scale","label":"Prompt adherence","type":"number","min":0,"max":1,"step":0.1,"default":0.5},{"key":"negative_prompt","label":"Negative prompt","type":"textarea","default":""}]'::jsonb,
 'https://docs.higgsfield.ai/docs/openapi.json', 'documented'),
('MiniMax Hailuo 2.3 — text to video', 'Hailuo video generation from a text prompt.', 'minimax/hailuo-2.3/standard/text-to-video', 'video', 'text-to-video',
 '[{"key":"duration","label":"Duration (seconds)","type":"select","options":[6,10],"default":6},{"key":"prompt_optimizer","label":"Prompt optimizer","type":"boolean","default":true}]'::jsonb,
 'https://docs.higgsfield.ai/docs/openapi.json', 'documented'),
('MiniMax Hailuo 2.3 — image to video', 'Animate a reference image with Hailuo.', 'minimax/hailuo-2.3/standard/image-to-video', 'video', 'image-to-video',
 '[{"key":"image_url","label":"Reference image","type":"image_url","required":true},{"key":"duration","label":"Duration (seconds)","type":"select","options":[6,10],"default":6},{"key":"prompt_optimizer","label":"Prompt optimizer","type":"boolean","default":true}]'::jsonb,
 'https://docs.higgsfield.ai/docs/openapi.json', 'documented');
