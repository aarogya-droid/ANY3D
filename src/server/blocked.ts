import type { Model } from "../engine/engine.ts";
import { ModelError } from "../engine/sandbox.ts";
import type { Step } from "../engine/steps.ts";

/**
 * A second safety net behind the rules in the tool descriptions. It only sees names, comments and
 * lettering, so it catches obvious cases and nothing more. Words with everyday meanings are left
 * to Claude to judge: a glue gun stand, a magazine rack, or a name sign for a dog called Yoda.
 */
const WEAPONS = /\b(handguns?|shotguns?|pistols?|rifles?|revolvers?|firearms?|glock|ar-?15|ak-?47|gun (stock|grip|barrel|sight|rail|mount|magazine|parts?|accessor(y|ies))s?|(gun|pistol|rifle) silencers?|suppressors?|bump ?stocks?|auto ?sears?|lower receivers?|picatinny|ammo|ammunition|grenades?|warheads?|landmines?|brass knuckles|knuckle ?dusters?|airsoft|paintball)\b/i;
const CHARACTERS = /\b(pok[eé]mon|pikachu|charizard|mickey mouse|minnie mouse|super mario|sonic the hedgehog|hello kitty|batman|superman|spider-?man|iron man|deadpool|darth vader|grogu|stormtroopers?|baby shark|peppa pig|paw patrol|shrek|lightning mcqueen|spongebob|totoro|naruto|labubu)\b/i;

export function refuseBlocked(model: Model): void {
  const lettering = (step: Step) => (step.kind === "pull" && step.shape.type === "text" ? [step.shape.text] : []);
  const words = [model.name, ...model.parts.flatMap((part) => [part.name, part.code, ...(part.steps ?? []).flatMap(lettering)])].join("\n");
  if (WEAPONS.test(words)) throw new ModelError("This tool doesn't make weapons, or parts or accessories for them. Tell the person, and don't try again under another name.");
  if (CHARACTERS.test(words)) throw new ModelError("This tool doesn't make copyrighted characters. Offer an original design with a similar feel instead.");
}
