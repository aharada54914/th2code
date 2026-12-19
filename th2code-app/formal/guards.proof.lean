import «guards.def»

set_option velvet.semantics.termination "total"
set_option autoImplicit false

prove_correct withinBudget by
  velvet_vcgen [withinBudget] with (expose_names)
  all_goals simp_all [Pure.withinBudget]

prove_correct canOfferRetry by
  velvet_vcgen [canOfferRetry] with (expose_names)
  all_goals simp_all [Pure.canOfferRetry]

prove_correct allowRendererRequest by
  velvet_vcgen [allowRendererRequest] with (expose_names)
  all_goals simp_all [Pure.allowRendererRequest]

#print axioms withinBudget.spec
#print axioms canOfferRetry.spec
#print axioms allowRendererRequest.spec
