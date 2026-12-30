# Choices

Optional follow-ups after finished work. A question the turn waits on (a missing fact, a decision, a go-ahead) is not a Choice; ask it with the question tool, or in prose. A Choice sends its label and context as a message, once, after the reply finished streaming. See [choices](/intelligent-ui/host/choices) for what the host checks.

<Demo src="intelligent-ui/choices" />

```ui
<Summary>Two ways to fix the flaky test</Summary>
<Choices>
<Choice primary={true} context="Wait for the login request before asserting.">Wait for the request</Choice>
<Choice context="Raise the timeout of the login step to ten seconds.">Raise the timeout</Choice>
<Choice disabled={true}>Skip the test</Choice>
</Choices>
```

## Choices and Choice

`Choices` holds only `Choice`. A `Choice` stands only inside `Choices`; its children are the label.

| Choices prop | Type   | Required | Notes                                               |
| ------------ | ------ | -------- | --------------------------------------------------- |
| `layout`     | string | No       | `tiles` weighs a few options beside each other      |
| `title`      | string | No       | What the choices answer, over them                  |

The primary choice, or else the first, stands out over the others, which are short buttons under it. The instructions for the agent do not name `layout` and `title` [yet](/intelligent-ui/host/compilation#components-the-agent-does-not-know).

| Prop       | Type    | Required | Notes                                                                 |
| ---------- | ------- | -------- | --------------------------------------------------------------------- |
| `context`  | string  | No       | The message it sends; the label without one                          |
| `primary`  | boolean | No       | The recommended step; it stands first                                 |
| `disabled` | boolean | No       | Shown, but cannot be picked                                           |

Write a short label and a precise context. The context is the agent's next prompt, so it must make sense without the block. Both are visible before a person picks: the context under the label, or in the tooltip of a short button.

The label and the context may read state, evaluated with the values on screen at the pick:

```ui
$scope = "failed"
<Segmented value={$scope}>
<Option value="failed">Failed only</Option>
<Option value="all">Everything</Option>
</Segmented>
<Choices>
<Choice context={"Rerun the " + $scope + " tests on main."}>Rerun</Choice>
</Choices>
```

A block is answered once. After a pick, every Choice and input closes, and the block shows which Choice answered and when.
