// Pinned coach.tasks.v1 catalog; never compile remote schemas.
export const taskCatalog = {
  protocol: "coach.tasks.v1",
  contracts: [
    {
      kind: "activity_reaction",
      schema_id: "coach.tasks.v1/activity_reaction",
      result_schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          activity_feedback: {
            type: "object",
            properties: {
              reaction: {
                type: "string",
                enum: [
                  "thumbs_up",
                  "flex",
                  "fire",
                  "trophy",
                  "rocket",
                  "clap",
                  "raised_hands",
                  "check",
                  "salute",
                  "chef_kiss",
                  "bullseye",
                  "lightning",
                  "heart",
                  "star",
                  "hundred",
                  "medal",
                  "eyes",
                  "thinking",
                  "memo",
                  "hourglass",
                  "search",
                  "question",
                  "thumbs_down",
                  "grimace",
                  "facepalm",
                  "warning",
                  "red_flag",
                  "no_entry",
                  "dizzy",
                  "cold",
                  "angry",
                  "punch",
                  "slap",
                  "explosion",
                  "skull",
                  "point",
                ],
              },
              reply_worthwhile: {
                type: "boolean",
              },
            },
            required: ["reaction", "reply_worthwhile"],
            additionalProperties: false,
          },
          general_advice: {
            type: "string",
            maxLength: 8000,
          },
          meal_recommendations: {
            maxItems: 3,
            type: "array",
            items: {
              type: "string",
              maxLength: 1000,
            },
          },
          recovery_recommendations: {
            maxItems: 3,
            type: "array",
            items: {
              type: "string",
              maxLength: 1000,
            },
          },
          day_closeout_meal_assessment: {
            type: "string",
            maxLength: 1000,
          },
        },
        required: ["activity_feedback", "general_advice"],
        additionalProperties: false,
      },
    },
    {
      kind: "activity_followup",
      schema_id: "coach.tasks.v1/activity_followup",
      result_schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          text: {
            type: "string",
            minLength: 1,
            maxLength: 8000,
          },
        },
        required: ["text"],
        additionalProperties: false,
      },
    },
    {
      kind: "daily_insight",
      schema_id: "coach.tasks.v1/daily_insight",
      result_schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          general_advice: {
            type: "string",
            minLength: 1,
            maxLength: 8000,
          },
          meal_recommendations: {
            maxItems: 3,
            type: "array",
            items: {
              type: "string",
              maxLength: 1000,
            },
          },
          recovery_recommendations: {
            maxItems: 3,
            type: "array",
            items: {
              type: "string",
              maxLength: 1000,
            },
          },
          workout_directives: {
            maxItems: 3,
            type: "array",
            items: {
              type: "object",
              properties: {
                activity_id: {
                  type: "string",
                  pattern: "^[a-f0-9]{24}$",
                },
                workout_exercise_id: {
                  type: "string",
                  pattern: "^[a-f0-9]{24}$",
                },
                exercise_id: {
                  type: "string",
                  pattern: "^[a-f0-9]{24}$",
                },
                exercise_name: {
                  type: "string",
                  minLength: 1,
                  maxLength: 160,
                },
                recommendation: {
                  type: "string",
                  maxLength: 1000,
                },
              },
              required: [
                "activity_id",
                "workout_exercise_id",
                "exercise_id",
                "exercise_name",
                "recommendation",
              ],
              additionalProperties: false,
            },
          },
          strategy_nudge: {
            type: "string",
            maxLength: 1000,
          },
          strategy_assessment: {
            anyOf: [
              {
                type: "object",
                properties: {
                  status_summary: {
                    type: "string",
                    maxLength: 1000,
                  },
                  milestones_reached: {
                    maxItems: 3,
                    type: "array",
                    items: {
                      type: "string",
                      maxLength: 1000,
                    },
                  },
                  milestones_upcoming: {
                    maxItems: 3,
                    type: "array",
                    items: {
                      type: "string",
                      maxLength: 1000,
                    },
                  },
                  milestones_overdue: {
                    maxItems: 3,
                    type: "array",
                    items: {
                      type: "string",
                      maxLength: 1000,
                    },
                  },
                  strategy_verdict: {
                    type: "string",
                    enum: ["on_track", "needs_attention", "needs_revision"],
                  },
                  strategy_verdict_reason: {
                    type: "string",
                    maxLength: 1000,
                  },
                },
                required: [
                  "status_summary",
                  "milestones_reached",
                  "milestones_upcoming",
                  "milestones_overdue",
                  "strategy_verdict",
                  "strategy_verdict_reason",
                ],
                additionalProperties: false,
              },
              {
                type: "null",
              },
            ],
          },
          nutrition_decision: {
            anyOf: [
              {
                type: "object",
                properties: {
                  decision: {
                    type: "string",
                    enum: ["adjust", "observe", "request_evidence"],
                  },
                  new_daily_calories: {
                    anyOf: [
                      { type: "integer", minimum: 1, maximum: 10000 },
                      { type: "null" },
                    ],
                  },
                  reason: { type: "string", minLength: 1, maxLength: 1000 },
                  uncertainty: {
                    type: "string",
                    minLength: 1,
                    maxLength: 1000,
                  },
                  review_after_days: {
                    type: "integer",
                    minimum: 1,
                    maximum: 90,
                  },
                  monitoring_goal: {
                    type: "string",
                    minLength: 1,
                    maxLength: 1000,
                  },
                },
                required: [
                  "decision",
                  "new_daily_calories",
                  "reason",
                  "uncertainty",
                  "review_after_days",
                  "monitoring_goal",
                ],
                additionalProperties: false,
              },
              { type: "null" },
            ],
          },
        },
        required: [
          "general_advice",
          "meal_recommendations",
          "recovery_recommendations",
          "workout_directives",
        ],
        additionalProperties: false,
      },
    },
    {
      kind: "media_chat",
      schema_id: "coach.tasks.v1/media_chat",
      result_schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          text: {
            type: "string",
            minLength: 1,
            maxLength: 8000,
          },
        },
        required: ["text"],
        additionalProperties: false,
      },
    },
    {
      kind: "workout_chat",
      schema_id: "coach.tasks.v1/workout_chat",
      result_schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          text: {
            type: "string",
            minLength: 1,
            maxLength: 8000,
          },
        },
        required: ["text"],
        additionalProperties: false,
      },
    },
    {
      kind: "exercise_chat",
      schema_id: "coach.tasks.v1/exercise_chat",
      result_schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          text: {
            type: "string",
            minLength: 1,
            maxLength: 8000,
          },
        },
        required: ["text"],
        additionalProperties: false,
      },
    },
    {
      kind: "workout_suggestions",
      schema_id: "coach.tasks.v1/workout_suggestions",
      result_schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          recommendations: {
            type: "object",
            propertyNames: {
              type: "string",
              pattern: "^[a-f0-9]{24}$",
            },
            additionalProperties: {
              type: "object",
              properties: {
                summary: {
                  type: "string",
                  maxLength: 1000,
                },
                warmup_weight: {
                  anyOf: [
                    {
                      type: "number",
                      minimum: 0,
                      maximum: 2000,
                    },
                    {
                      type: "null",
                    },
                  ],
                },
                warmup_sets: {
                  anyOf: [
                    {
                      type: "integer",
                      minimum: 0,
                      maximum: 20,
                    },
                    {
                      type: "null",
                    },
                  ],
                },
                target_weight: {
                  anyOf: [
                    {
                      type: "number",
                      minimum: 0,
                      maximum: 2000,
                    },
                    {
                      type: "null",
                    },
                  ],
                },
                target_reps: {
                  anyOf: [
                    {
                      type: "integer",
                      minimum: 0,
                      maximum: 1000,
                    },
                    {
                      type: "null",
                    },
                  ],
                },
                target_working_sets: {
                  anyOf: [
                    {
                      type: "integer",
                      minimum: 0,
                      maximum: 30,
                    },
                    {
                      type: "null",
                    },
                  ],
                },
                target_volume: {
                  anyOf: [
                    {
                      type: "number",
                      minimum: 0,
                      maximum: 1000000,
                    },
                    {
                      type: "null",
                    },
                  ],
                },
                target_duration_seconds: {
                  anyOf: [
                    {
                      type: "integer",
                      minimum: 0,
                      maximum: 86400,
                    },
                    {
                      type: "null",
                    },
                  ],
                },
                intensity: {
                  anyOf: [
                    {
                      type: "string",
                      enum: ["low", "moderate", "high"],
                    },
                    {
                      type: "null",
                    },
                  ],
                },
              },
              required: ["summary"],
              additionalProperties: false,
            },
          },
        },
        required: ["recommendations"],
        additionalProperties: false,
      },
    },
    {
      kind: "exercise_suggestions",
      schema_id: "coach.tasks.v1/exercise_suggestions",
      result_schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          summary: {
            type: "string",
            maxLength: 1000,
          },
          reply_worthwhile: {
            type: "boolean",
          },
          reply_reason: {
            anyOf: [
              {
                type: "string",
                enum: [
                  "safety_or_form",
                  "meaningful_performance_change",
                  "progression_adjustment",
                ],
              },
              {
                type: "null",
              },
            ],
          },
          reactions: {
            maxItems: 40,
            type: "array",
            items: {
              type: "object",
              properties: {
                target_event_key: {
                  type: "string",
                  minLength: 1,
                  maxLength: 240,
                },
                reaction: {
                  type: "string",
                  enum: [
                    "thumbs_up",
                    "flex",
                    "fire",
                    "trophy",
                    "rocket",
                    "clap",
                    "raised_hands",
                    "check",
                    "salute",
                    "chef_kiss",
                    "bullseye",
                    "lightning",
                    "heart",
                    "star",
                    "hundred",
                    "medal",
                    "eyes",
                    "thinking",
                    "memo",
                    "hourglass",
                    "search",
                    "question",
                    "thumbs_down",
                    "grimace",
                    "facepalm",
                    "warning",
                    "red_flag",
                    "no_entry",
                    "dizzy",
                    "cold",
                    "angry",
                    "punch",
                    "slap",
                    "explosion",
                    "skull",
                    "point",
                  ],
                },
              },
              required: ["target_event_key", "reaction"],
              additionalProperties: false,
            },
          },
          concern_evidence: {
            anyOf: [
              {
                type: "object",
                properties: {
                  evidence_type: {
                    type: "string",
                    enum: [
                      "form",
                      "pain",
                      "safety",
                      "performance_change",
                      "progression",
                    ],
                  },
                  signal: {
                    type: "string",
                    enum: [
                      "reps",
                      "load",
                      "rir",
                      "rpe",
                      "duration",
                      "tempo",
                      "range_of_motion",
                      "volume",
                      "alignment",
                      "stability",
                      "symmetry",
                      "balance",
                      "control",
                      "pain",
                      "discomfort",
                      "dizziness",
                      "loss_of_control",
                      "equipment",
                      "acute_symptom",
                    ],
                  },
                  polarity: {
                    type: "string",
                    enum: ["present", "absent", "ambiguous"],
                  },
                  target_event_key: {
                    type: "string",
                    minLength: 1,
                    maxLength: 240,
                  },
                  workout_exercise_id: {
                    type: "string",
                    pattern: "^[a-f0-9]{24}$",
                  },
                  set_index: {
                    type: "integer",
                    minimum: 0,
                    maximum: 999,
                  },
                  comparison_role: {
                    type: "string",
                    enum: ["none", "subject"],
                  },
                  comparison_set_indices: {
                    maxItems: 40,
                    type: "array",
                    items: {
                      type: "integer",
                      minimum: 0,
                      maximum: 999,
                    },
                  },
                },
                required: [
                  "evidence_type",
                  "signal",
                  "polarity",
                  "target_event_key",
                  "workout_exercise_id",
                  "set_index",
                  "comparison_role",
                  "comparison_set_indices",
                ],
                additionalProperties: false,
              },
              {
                type: "null",
              },
            ],
          },
          question: {
            anyOf: [
              {
                type: "string",
                maxLength: 1000,
              },
              {
                type: "null",
              },
            ],
          },
          question_type: {
            anyOf: [
              {
                type: "string",
                enum: ["yes_no", "choice", "open"],
              },
              {
                type: "null",
              },
            ],
          },
          question_choices: {
            anyOf: [
              {
                maxItems: 8,
                type: "array",
                items: {
                  type: "string",
                  minLength: 1,
                  maxLength: 200,
                },
              },
              {
                type: "null",
              },
            ],
          },
          warmup_weight: {
            anyOf: [
              {
                type: "number",
                minimum: 0,
                maximum: 2000,
              },
              {
                type: "null",
              },
            ],
          },
          warmup_sets: {
            anyOf: [
              {
                type: "integer",
                minimum: 0,
                maximum: 20,
              },
              {
                type: "null",
              },
            ],
          },
          target_weight: {
            anyOf: [
              {
                type: "number",
                minimum: 0,
                maximum: 2000,
              },
              {
                type: "null",
              },
            ],
          },
          target_reps: {
            anyOf: [
              {
                type: "integer",
                minimum: 0,
                maximum: 1000,
              },
              {
                type: "null",
              },
            ],
          },
          target_working_sets: {
            anyOf: [
              {
                type: "integer",
                minimum: 0,
                maximum: 30,
              },
              {
                type: "null",
              },
            ],
          },
          target_volume: {
            anyOf: [
              {
                type: "number",
                minimum: 0,
                maximum: 1000000,
              },
              {
                type: "null",
              },
            ],
          },
          target_duration_seconds: {
            anyOf: [
              {
                type: "integer",
                minimum: 0,
                maximum: 86400,
              },
              {
                type: "null",
              },
            ],
          },
          intensity: {
            anyOf: [
              {
                type: "string",
                enum: ["low", "moderate", "high"],
              },
              {
                type: "null",
              },
            ],
          },
        },
        required: ["summary", "reply_worthwhile", "reactions"],
        additionalProperties: false,
      },
    },
    {
      kind: "day_closure",
      schema_id: "coach.tasks.v1/day_closure",
      result_schema: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "object",
        properties: {
          activity_feedback: {
            type: "object",
            properties: {
              reaction: {
                type: "string",
                enum: [
                  "thumbs_up",
                  "flex",
                  "fire",
                  "trophy",
                  "rocket",
                  "clap",
                  "raised_hands",
                  "check",
                  "salute",
                  "chef_kiss",
                  "bullseye",
                  "lightning",
                  "heart",
                  "star",
                  "hundred",
                  "medal",
                  "eyes",
                  "thinking",
                  "memo",
                  "hourglass",
                  "search",
                  "question",
                  "thumbs_down",
                  "grimace",
                  "facepalm",
                  "warning",
                  "red_flag",
                  "no_entry",
                  "dizzy",
                  "cold",
                  "angry",
                  "punch",
                  "slap",
                  "explosion",
                  "skull",
                  "point",
                ],
              },
              reply_worthwhile: { type: "boolean", const: true },
            },
            required: ["reaction", "reply_worthwhile"],
            additionalProperties: false,
          },
          general_advice: {
            type: "string",
            minLength: 1,
            maxLength: 8000,
          },
          day_closeout_meal_assessment: {
            type: "string",
            minLength: 1,
            maxLength: 1000,
          },
          meal_recommendations: {
            maxItems: 3,
            type: "array",
            items: {
              type: "string",
              maxLength: 1000,
            },
          },
          recovery_recommendations: {
            maxItems: 3,
            type: "array",
            items: {
              type: "string",
              maxLength: 1000,
            },
          },
        },
        required: [
          "activity_feedback",
          "general_advice",
          "day_closeout_meal_assessment",
        ],
        additionalProperties: false,
      },
    },
  ],
} as const;

// Exact pre-extension daily_insight contract still advertised by backends that
// predate nutrition_decision. Accepted only by exact equality with this local
// copy (never compiled from remote input); its strict schema rejects the field.
// exercise_suggestions with the optional next_set_outcomes extension
// (backend capabilities.result_extensions). Delivered only on a lease whose
// claim named the extension; accepted by exact equality with this local copy.
const baseExerciseSuggestions = taskCatalog.contracts.find(
  (c) => c.kind === "exercise_suggestions",
)!;
const baseWorkoutSuggestions = taskCatalog.contracts.find(
  (c) => c.kind === "workout_suggestions",
)!;
const targetScopeProperty = { type: "string", enum: ["all_pending_working"] };
export const TARGET_SCOPE_WORKOUT_SUGGESTIONS =
  "target_scope_workout_suggestions";
export const TARGET_SCOPE_EXERCISE_SUGGESTIONS =
  "target_scope_exercise_suggestions";
export const TARGET_SCOPE_EXERCISE_SUGGESTIONS_WITH_NEXT_SET_OUTCOMES =
  "target_scope_exercise_suggestions_with_next_set_outcomes";
const baseWorkoutProperties = (baseWorkoutSuggestions.result_schema as any)
  .properties;
const baseRecommendation =
  baseWorkoutProperties.recommendations.additionalProperties;
export const targetScopeWorkoutSuggestionsContract = {
  ...baseWorkoutSuggestions,
  result_schema: {
    ...(baseWorkoutSuggestions.result_schema as any),
    properties: {
      ...baseWorkoutProperties,
      recommendations: {
        ...baseWorkoutProperties.recommendations,
        additionalProperties: {
          ...baseRecommendation,
          properties: {
            ...baseRecommendation.properties,
            target_scope: targetScopeProperty,
          },
        },
      },
    },
  },
};
export const targetScopeExerciseSuggestionsContract = {
  ...baseExerciseSuggestions,
  result_schema: {
    ...(baseExerciseSuggestions.result_schema as any),
    properties: {
      ...(baseExerciseSuggestions.result_schema as any).properties,
      target_scope: targetScopeProperty,
    },
  },
};
const reactionKeys = (baseExerciseSuggestions.result_schema as any).properties
  .reactions.items.properties.reaction;
const preparedOutcome = {
  type: "object",
  properties: {
    reaction: reactionKeys,
    message: {
      anyOf: [{ type: "string", maxLength: 600 }, { type: "null" }],
    },
  },
  required: ["reaction"],
  additionalProperties: false,
};
export const NEXT_SET_OUTCOMES = "next_set_outcomes";
export const nextSetOutcomesContract = {
  ...baseExerciseSuggestions,
  result_schema: {
    ...(baseExerciseSuggestions.result_schema as any),
    properties: {
      ...(baseExerciseSuggestions.result_schema as any).properties,
      next_set_outcomes: {
        anyOf: [
          {
            type: "object",
            properties: {
              set_index: { type: "integer", minimum: 0, maximum: 999 },
              met: preparedOutcome,
              over: preparedOutcome,
              short: preparedOutcome,
              well_short: preparedOutcome,
            },
            required: ["set_index"],
            additionalProperties: false,
          },
          { type: "null" },
        ],
      },
    },
  },
};
export const targetScopeExerciseSuggestionsWithNextSetOutcomesContract = {
  ...targetScopeExerciseSuggestionsContract,
  kind: "exercise_suggestions",
  result_schema: {
    ...(targetScopeExerciseSuggestionsContract.result_schema as any),
    properties: {
      ...(targetScopeExerciseSuggestionsContract.result_schema as any)
        .properties,
      next_set_outcomes:
        nextSetOutcomesContract.result_schema.properties.next_set_outcomes,
    },
  },
};
export const legacyDailyInsightContract = {
  kind: "daily_insight",
  schema_id: "coach.tasks.v1/daily_insight",
  result_schema: {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      general_advice: {
        type: "string",
        minLength: 1,
        maxLength: 8000,
      },
      meal_recommendations: {
        maxItems: 3,
        type: "array",
        items: {
          type: "string",
          maxLength: 1000,
        },
      },
      recovery_recommendations: {
        maxItems: 3,
        type: "array",
        items: {
          type: "string",
          maxLength: 1000,
        },
      },
      workout_directives: {
        maxItems: 3,
        type: "array",
        items: {
          type: "object",
          properties: {
            activity_id: {
              type: "string",
              pattern: "^[a-f0-9]{24}$",
            },
            workout_exercise_id: {
              type: "string",
              pattern: "^[a-f0-9]{24}$",
            },
            exercise_id: {
              type: "string",
              pattern: "^[a-f0-9]{24}$",
            },
            exercise_name: {
              type: "string",
              minLength: 1,
              maxLength: 160,
            },
            recommendation: {
              type: "string",
              maxLength: 1000,
            },
          },
          required: [
            "activity_id",
            "workout_exercise_id",
            "exercise_id",
            "exercise_name",
            "recommendation",
          ],
          additionalProperties: false,
        },
      },
      strategy_nudge: {
        type: "string",
        maxLength: 1000,
      },
      strategy_assessment: {
        anyOf: [
          {
            type: "object",
            properties: {
              status_summary: {
                type: "string",
                maxLength: 1000,
              },
              milestones_reached: {
                maxItems: 3,
                type: "array",
                items: {
                  type: "string",
                  maxLength: 1000,
                },
              },
              milestones_upcoming: {
                maxItems: 3,
                type: "array",
                items: {
                  type: "string",
                  maxLength: 1000,
                },
              },
              milestones_overdue: {
                maxItems: 3,
                type: "array",
                items: {
                  type: "string",
                  maxLength: 1000,
                },
              },
              strategy_verdict: {
                type: "string",
                enum: ["on_track", "needs_attention", "needs_revision"],
              },
              strategy_verdict_reason: {
                type: "string",
                maxLength: 1000,
              },
            },
            required: [
              "status_summary",
              "milestones_reached",
              "milestones_upcoming",
              "milestones_overdue",
              "strategy_verdict",
              "strategy_verdict_reason",
            ],
            additionalProperties: false,
          },
          {
            type: "null",
          },
        ],
      },
    },
    required: [
      "general_advice",
      "meal_recommendations",
      "recovery_recommendations",
      "workout_directives",
    ],
    additionalProperties: false,
  },
} as const;
