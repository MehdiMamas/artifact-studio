# UML (read when a diagram frame is a UML type)
Owner's rule: "as part of artifact rules make uml diagrams". Every product blueprint holds these in standard UML notation, drawn from the real code (or the plan), each frame titled with its UML type ("UML class diagram: Ride"):
- **Use case** (`data-diagram="usecase"`): every actor and each thing it does, inside the system boundary.
- **Class** (`data-diagram="class"`): the domain model; entities, attributes with types, associations with multiplicities (`1`, `0..*`), from the real models or schema with file:line.
- **Component** (`data-diagram="component"`) and **deployment** (`data-diagram="deployment"`): the parts with their interfaces, and the nodes each runs on (device, host, service, region).
- **Sequence** (`sequence`) per main action, **state machine** (`state`) per entity with a status, **activity** with swimlanes (the `flow` frame above, titled "UML activity diagram").
- **Tool**: PlantUML (`brew install plantuml`), rendered locally with `plantuml -tsvg`; never the public PlantUML server, the source is private. Set its colours and font from the token table (`skinparam` or a `<style>` block) so the palette check passes, inline the SVG with `role="img"` and an `aria-label` (the diagram check), and keep the `.puml` source as a file beside the frame. No hand-drawn boxes for UML frames.
