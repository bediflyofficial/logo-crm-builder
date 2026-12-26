ALTER TABLE public.ai_models ADD COLUMN reference_settings jsonb NOT NULL DEFAULT '{"enabled":false,"image":false,"video":false,"audio":false,"maxCount":15,"formats":[]}'::jsonb CHECK (jsonb_typeof(reference_settings) = 'object');
UPDATE public.ai_models SET reference_settings = '{"enabled":true,"image":true,"video":true,"audio":true,"maxCount":15,"formats":["image/png","image/jpeg","image/webp","video/mp4","video/quicktime","video/webm","audio/mpeg","audio/wav","audio/x-wav","audio/mp4","audio/ogg"]}'::jsonb WHERE endpoint_path IN ('bytedance/seedance-2.0/text-to-video','bytedance/seedance-2.0/image-to-video','bytedance/seedance-2.0/reference-to-video');
ALTER TABLE public.ai_media DROP CONSTRAINT ai_media_media_type_check;
ALTER TABLE public.ai_media ADD CONSTRAINT ai_media_media_type_check CHECK (media_type IN ('image','video','audio'));
CREATE FUNCTION public.ai_resolve_video_mode() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE mode text; settings jsonb; endpoint text;
BEGIN
 mode := NEW.params->>'__video_mode';
 IF mode IS NULL THEN RETURN NEW; END IF;
 SELECT endpoint_path,reference_settings INTO endpoint,settings FROM public.ai_models WHERE id=NEW.model_id;
 IF endpoint NOT IN ('bytedance/seedance-2.0/text-to-video','bytedance/seedance-2.0/image-to-video','bytedance/seedance-2.0/reference-to-video') OR mode NOT IN ('text-to-video','image-to-video','reference-to-video') THEN RAISE EXCEPTION 'AI_MODEL_UNAVAILABLE'; END IF;
 IF mode='reference-to-video' AND NOT coalesce((settings->>'enabled')::boolean,false) THEN RAISE EXCEPTION 'AI_MODEL_UNAVAILABLE'; END IF;
 NEW.endpoint_path := 'bytedance/seedance-2.0/' || mode;
 NEW.params := NEW.params - '__video_mode';
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.ai_resolve_video_mode() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.ai_resolve_video_mode() TO service_role;
CREATE TRIGGER ai_generation_video_mode BEFORE INSERT ON public.ai_generations FOR EACH ROW EXECUTE FUNCTION public.ai_resolve_video_mode();