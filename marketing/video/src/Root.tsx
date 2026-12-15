import { Composition } from "remotion";
import { Apresentacao, TOTAL } from "./Apresentacao";

export const Root = () => (
  <>
    <Composition id="Apresentacao" component={Apresentacao} durationInFrames={TOTAL} fps={30} width={1920} height={1080} />
    <Composition id="ApresentacaoVertical" component={Apresentacao} durationInFrames={TOTAL} fps={30} width={1080} height={1920} />
  </>
);
